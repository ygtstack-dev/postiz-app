import { Injectable } from '@nestjs/common';
import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc';
import timezonePlugin from 'dayjs/plugin/timezone';
import { chunk, groupBy, sortBy, uniq, uniqBy } from 'lodash';
import {
  ActiveChatChannel,
  CHAT_TIMEZONE,
  ChatNotificationsService,
} from '@gitroom/nestjs-libraries/database/prisma/notifications/chat-notifications.service';
import { PostsService } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.service';
import { PostMetricsService } from '@gitroom/nestjs-libraries/database/prisma/post-metrics/post-metrics.service';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';

dayjs.extend(utc);
dayjs.extend(timezonePlugin);

type DayPost = Awaited<ReturnType<PostsService['getPostsOfDays']>>[number];
type FailedPost = Awaited<ReturnType<PostsService['getFailedPosts']>>[number];

// a post on a day, a repeating one has more of them. An incomplete one is
// online, only something after the publish failed
interface Entry {
  id: string;
  at: Date;
  status: 'published' | 'incomplete' | 'failed' | 'waiting' | 'draft';
  channel: DayPost['integration'];
}

const ORGANIZATIONS_AT_ONCE = 5;
const FAILED_HOURS = 24;
const ALARM_AGES = [6, 24];
const ALARM_ROW_HOURS = 6;
const ALARM_MIN_POSTS = 5;
const ALARM_MIN_VIEWS = 50;
const REPORT_LATE_HOURS = 3;
const REPORT_KEPT_SECONDS = 60 * 60;
const LOOKED_KEPT_SECONDS = 2 * 24 * 60 * 60;
const VIEWS_AT_ONCE = 3;
const VIEWS_SECONDS = 60;
const REASON_LENGTH = 120;
const DAYS_AHEAD = [1, 2, 3];
const WEEKS_BACK = [7, 14, 21, 28];

const FAILURES = {
  reconnect: 'kanalın yeniden bağlanması gerekiyor',
  disabled: 'kanal devre dışı',
};

// What the chat of an organization is told, and when
@Injectable()
export class ChatReportsService {
  constructor(
    private _chatNotificationsService: ChatNotificationsService,
    private _postsService: PostsService,
    private _postMetricsService: PostMetricsService
  ) {}

  async run() {
    const now = new Date();
    const channels = await this._chatNotificationsService.activeChannels();

    // a report can take a minute, what failed is told before it
    for (const part of [this.problems, this.alarms, this.report]) {
      for (const some of chunk(channels, ORGANIZATIONS_AT_ONCE)) {
        await Promise.all(
          some.map((channel) =>
            part
              .call(this, channel, now)
              .catch((err) =>
                this._chatNotificationsService.log(channel.organizationId, err)
              )
          )
        );
      }
    }
  }

  private async problems(channel: ActiveChatChannel, now: Date) {
    if (!channel.settings.problems) {
      return;
    }

    const since = await this._chatNotificationsService.problemsSince(
      channel.organizationId
    );
    const day = dayjs(now).subtract(FAILED_HOURS, 'hour').toDate();
    const from = since > day ? since : day;
    // an edit makes the post newer, not its failure. The time of the failure is
    // stored a moment after the post, so one of this minute is left for later
    const until = dayjs(now).subtract(1, 'minute').toDate();
    const posts = (
      await this._postsService.getFailedPosts(channel.organizationId, {
        updatedAt: { gte: from },
      })
    ).filter((p) => p.failedAt >= from && p.failedAt <= until);
    const labels = await this.labels(channel, posts);
    await this._chatNotificationsService.tell(
      channel,
      posts.map((post) => ({
        key: `failed:${post.id}:${post.failedAt.toISOString()}`,
        text: this.failure(labels[post.id], post),
      }))
    );
  }

  private async alarms(channel: ActiveChatChannel, now: Date) {
    const { takeoff, slowStart, factor } = channel.settings;
    if (!takeoff && !slowStart) {
      return;
    }

    const posts = (
      await this._postMetricsService.newAgainstUsual(
        channel.organizationId,
        ALARM_AGES,
        dayjs(now).subtract(ALARM_ROW_HOURS, 'hour').toDate()
      )
    ).flatMap((post) => {
      const { views, usual, earlier, hours, integrationId } = post;
      if (
        integrationId === channel.id ||
        usual === null ||
        earlier < ALARM_MIN_POSTS
      ) {
        return [];
      }
      if (
        takeoff &&
        views >= usual * factor &&
        views >= usual + ALARM_MIN_VIEWS
      ) {
        return [{ ...post, usual, kind: 'takeoff' as const }];
      }
      return slowStart &&
        hours === ALARM_AGES[0] &&
        usual >= ALARM_MIN_VIEWS &&
        views <= usual / 2
        ? [{ ...post, usual, kind: 'slow' as const }]
        : [];
    });

    const labels = await this.labels(channel, posts);
    await this._chatNotificationsService.tell(
      channel,
      // both ages can come in with one run
      uniqBy(posts, (p) => `${p.id}:${p.kind}`).map((post) => ({
        key: `${post.kind}:${post.id}:${post.publishedAt.toISOString()}`,
        text: `${post.kind === 'takeoff' ? '🚀' : '🐢'} ${labels[post.id]} ${
          post.kind === 'takeoff' ? 'yükselişte' : 'yavaş başladı'
        }\n${post.hours} saatte ${this.number(
          post.views
        )} izlenme, bu kanalda genelde ${this.number(post.usual)}`,
      }))
    );
  }

  private async report(channel: ActiveChatChannel, now: Date) {
    const { report, emptyDays, time } = channel.settings;
    const due = this.due(time, now);
    if ((!report && !emptyDays) || !due) {
      return;
    }

    // a report in the morning is about the day before
    const day = (due.hour() < 12 ? due.subtract(1, 'day') : due).startOf('day');
    const key = this.reportKey(channel, day);
    if (await this._chatNotificationsService.told(key)) {
      return;
    }

    const refused = `chat-report:${key}:${report}:${emptyDays}`;
    const text =
      (await ioRedis.get(refused)) || (await this.compose(channel, day, now));
    if (!text) {
      await this._chatNotificationsService.claim(key);
      return;
    }

    // the platforms are not asked for the views again after a refusal
    if (
      (await this._chatNotificationsService.tell(channel, [{ key, text }])) ===
      'refused'
    ) {
      await ioRedis.set(refused, text, 'EX', REPORT_KEPT_SECONDS);
    }
  }

  // The last time the report was due, when that is not too long ago
  private due(time: string, now: Date) {
    return [0, 1]
      .map((days) =>
        dayjs.tz(
          `${dayjs(now)
            .tz(CHAT_TIMEZONE)
            .subtract(days, 'day')
            .format('YYYY-MM-DD')} ${time}`,
          CHAT_TIMEZONE
        )
      )
      .find((due) => {
        const late = dayjs(now).diff(due, 'hour', true);
        return late >= 0 && late <= REPORT_LATE_HOURS;
      });
  }

  private async compose(
    channel: ActiveChatChannel,
    day: dayjs.Dayjs,
    now: Date
  ) {
    const { report, emptyDays } = channel.settings;
    const yesterday = day.subtract(1, 'day');
    const looked = report && (await this.looked(channel, yesterday));
    const from = emptyDays
      ? day.subtract(Math.max(...WEEKS_BACK) - 1, 'day')
      : looked
      ? yesterday
      : day;
    const to = day.add(emptyDays ? Math.max(...DAYS_AHEAD) + 1 : 1, 'day');
    if (report) {
      await ioRedis.set(
        `chat-report:looked:${this.reportKey(channel, day)}`,
        new Date().toISOString(),
        'EX',
        LOOKED_KEPT_SECONDS
      );
    }
    const entries = (
      await this._postsService.getPostsOfDays(
        channel.organizationId,
        from.toDate(),
        to.toDate()
      )
    )
      .filter((post) => post.integration.id !== channel.id)
      .flatMap((post) => this.entries(post, from.toDate(), to.toDate()));

    const lines = report
      ? await this.dayLines(
          channel,
          entries.filter((p) => this.dayOf(p.at) === day.format('YYYY-MM-DD')),
          now
        )
      : [];
    const later = looked
      ? await this.dayLines(
          channel,
          entries.filter(
            (p) =>
              ['published', 'incomplete'].includes(p.status) &&
              this.dayOf(p.at) === yesterday.format('YYYY-MM-DD') &&
              p.at > looked
          ),
          now
        )
      : [];
    const empty = emptyDays ? this.emptyDays(entries, day) : [];

    return [
      ...(lines.length
        ? [
            [
              `Günün raporu · ${this._chatNotificationsService.time(
                day.toDate(),
                'D MMMM dddd'
              )}`,
              ...lines,
            ].join('\n'),
          ]
        : []),
      ...(later.length
        ? [['Dün rapordan sonra çıkanlar', ...later].join('\n')]
        : []),
      ...(empty.length ? [['Boş günler', ...empty].join('\n')] : []),
    ].join('\n\n');
  }

  private reportKey(channel: ActiveChatChannel, day: dayjs.Dayjs) {
    return `report:${channel.organizationId}:${day.format('YYYY-MM-DD')}`;
  }

  // When the posts of a day were read for its report, if that was told
  private async looked(channel: ActiveChatChannel, day: dayjs.Dayjs) {
    const key = this.reportKey(channel, day);
    const looked = await ioRedis.get(`chat-report:looked:${key}`);
    return looked && (await this._chatNotificationsService.told(key))
      ? new Date(looked)
      : undefined;
  }

  private async dayLines(
    channel: ActiveChatChannel,
    entries: Entry[],
    now: Date
  ) {
    const posts = sortBy(
      entries.filter((p) => p.status !== 'draft'),
      (p) => ['published', 'incomplete', 'failed', 'waiting'].indexOf(p.status),
      (p) => p.at
    );
    if (!posts.length) {
      return [];
    }

    const failed = posts
      .filter((p) => ['incomplete', 'failed'].includes(p.status))
      .map((p) => p.id);
    const failures = new Map(
      (failed.length
        ? await this._postsService.getFailedPosts(channel.organizationId, {
            id: { in: failed },
          })
        : []
      ).map((p) => [p.id, p])
    );
    const labels = await this.labels(channel, posts);
    const views = await this.views(
      channel.organizationId,
      uniq(
        posts
          .filter(
            (p) =>
              failures.get(p.id)?.online ??
              ['published', 'incomplete'].includes(p.status)
          )
          .map((p) => p.id)
      )
    );

    return posts.map(({ id, at, status }) => {
      const label = `${labels[id]}${
        typeof views[id] === 'number'
          ? ` · ${this.number(views[id]!)} izlenme`
          : ''
      }`;
      // the workflow writes the error of a try that is not the last one too
      const failure = failures.get(id);
      if (status === 'published' || (status === 'incomplete' && !failure)) {
        return `✅ ${label}`;
      }
      if (status === 'waiting') {
        return `⏳ ${label} · saat ${this._chatNotificationsService.time(
          at,
          'HH.mm'
        )}${at < now ? ', gecikti' : ''}`;
      }
      return failure
        ? this.failure(label, failure)
        : `⏳ ${label} · yeniden deneniyor`;
    });
  }

  // The days ahead a channel usually publishes on and has nothing planned for
  private emptyDays(entries: Entry[], day: dayjs.Dayjs) {
    return Object.values(
      groupBy(
        entries.filter((p) => !p.channel.disabled),
        (p) => p.channel.id
      )
    ).flatMap((posts) => {
      const has = (offset: number, statuses: Entry['status'][]) => {
        const date = day.add(offset, 'day').format('YYYY-MM-DD');
        return posts.some(
          (p) => statuses.includes(p.status) && this.dayOf(p.at) === date
        );
      };
      const published = (offsets: number[]) =>
        offsets.filter((offset) => has(offset, ['published', 'incomplete']))
          .length;
      const daily = published([0, -1, -2, -3, -4, -5, -6]) >= 6;

      const empty = DAYS_AHEAD.filter(
        (ahead) =>
          (daily || published(WEEKS_BACK.map((back) => ahead - back)) >= 3) &&
          !has(ahead, ['published', 'failed', 'waiting'])
      ).map(
        (ahead) =>
          `${this._chatNotificationsService.time(
            day.add(ahead, 'day').toDate(),
            'D MMMM dddd'
          )}${has(ahead, ['draft']) ? ' (taslak var)' : ''}`
      );

      return empty.length
        ? [
            `${this._chatNotificationsService.channelLabel(
              posts[0].channel
            )}: ${empty.join(', ')}`,
          ]
        : [];
    });
  }

  // A post with its days in the range. The row of a repeating one has the date
  // of its first time and what happened at its last one.
  private entries(post: DayPost, from: Date, to: Date): Entry[] {
    const { id, state, publishDate, integration: channel } = post;
    const interval = post.intervalInDays || 0;
    const times = [publishDate];
    if (interval > 0) {
      const skip = Math.max(
        Math.ceil(dayjs.utc(from).diff(publishDate, 'day', true) / interval) -
          1,
        0
      );
      times[0] = dayjs
        .utc(publishDate)
        .add(skip * interval, 'day')
        .toDate();
      for (
        let next = dayjs.utc(times[0]).add(interval, 'day');
        next.isBefore(to);
        next = next.add(interval, 'day')
      ) {
        times.push(next.toDate());
      }
    }

    const last =
      state === 'ERROR' && interval
        ? post.updatedAt
        : post.publishedAt || publishDate;
    return times
      .flatMap((at, index): Entry[] => {
        const entry = { id, at, channel };
        if (state === 'DRAFT' || state === 'QUEUE') {
          return [
            { ...entry, status: state === 'DRAFT' ? 'draft' : 'waiting' },
          ];
        }
        const latest = !times[index + 1] || times[index + 1] > last;
        if (interval && at > last) {
          // an error ends the chain
          return state === 'ERROR' ? [] : [{ ...entry, status: 'waiting' }];
        }
        if (state === 'ERROR' && latest) {
          return post.publishedAt && post.publishedAt >= at
            ? [{ ...entry, at: post.publishedAt, status: 'incomplete' }]
            : [{ ...entry, status: 'failed' }];
        }
        return [
          {
            ...entry,
            at: latest && state !== 'ERROR' ? last : at,
            status: 'published',
          },
        ];
      })
      .filter((p) => p.at >= from && p.at < to);
  }

  // What the platforms count by now, without the ones that are too slow
  private async views(orgId: string, ids: string[]) {
    const views: Record<string, number | null> = {};
    const left = [...ids];
    let timer: NodeJS.Timeout;
    await Promise.race([
      Promise.all(
        Array.from({ length: VIEWS_AT_ONCE }, async () => {
          for (let id = left.shift(); id; id = left.shift()) {
            views[id] = await this._postMetricsService
              .viewsNow(orgId, id)
              .catch((): null => null);
          }
        })
      ),
      new Promise((resolve) => {
        timer = setTimeout(resolve, VIEWS_SECONDS * 1000);
      }),
    ]).finally(() => clearTimeout(timer));
    left.length = 0;

    return views;
  }

  private failure(label: string, { online, code, reason }: FailedPost) {
    if (code === 'unconfirmed') {
      return `${
        online
          ? `⚠️ ${label} · yayında ama devamının çıkıp çıkmadığı bilinmiyor`
          : `❓ ${label} · yayımlanıp yayımlanmadığı bilinmiyor`
      }, yeniden paylaşmadan önce kanala bakın`;
    }

    const characters = Array.from((reason || '').replace(/\s+/g, ' ').trim());
    const text = code
      ? FAILURES[code]
      : characters.length > REASON_LENGTH
      ? `${characters.slice(0, REASON_LENGTH).join('').trim()}…`
      : characters.join('');
    const why = text ? `: ${text}` : '';
    return online
      ? `⚠️ ${label} · yayında ama bir şey eksik${why}`
      : `❌ ${label} çıkmadı${why}`;
  }

  private async labels(channel: ActiveChatChannel, posts: { id: string }[]) {
    return posts.length
      ? this._chatNotificationsService.labels(
          channel.organizationId,
          posts.map((p) => p.id)
        )
      : {};
  }

  private dayOf(date: Date) {
    return this._chatNotificationsService.time(date, 'YYYY-MM-DD');
  }

  private number(value: number) {
    return Math.round(value).toLocaleString('tr');
  }
}
