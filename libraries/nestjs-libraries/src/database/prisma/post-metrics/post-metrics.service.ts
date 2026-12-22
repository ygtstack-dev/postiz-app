import { HttpException, Injectable } from '@nestjs/common';
import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc';
import timezonePlugin from 'dayjs/plugin/timezone';
import { groupBy, mapValues, uniq } from 'lodash';
import { PostMetricsRepository } from '@gitroom/nestjs-libraries/database/prisma/post-metrics/post-metrics.repository';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import { PostsService } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.service';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import { NotificationService } from '@gitroom/nestjs-libraries/database/prisma/notifications/notification.service';
import { IntegrationManager } from '@gitroom/nestjs-libraries/integrations/integration.manager';
import { AnalyticsData } from '@gitroom/nestjs-libraries/integrations/social/social.integrations.interface';
import { metricHours } from '@gitroom/nestjs-libraries/dtos/analytics/post.metrics.dto';
import { AiTextsService } from '@gitroom/nestjs-libraries/chat/ai.texts.service';
import { stripHtmlValidation } from '@gitroom/helpers/utils/strip.html.validation';

dayjs.extend(utc);
dayjs.extend(timezonePlugin);

export interface PostMetric {
  key?: string;
  label: string;
  value: number;
  average?: boolean;
  ratio?: boolean;
  // values along a video, `value` is their average
  curve?: { position: number; value: number }[];
  // the length of the video
  seconds?: number;
}

// a post can go out later than planned, the workflow tries for up to two days
const LATE_PUBLISH_HOURS = 48;
const CAPTURE_PAGE = 50;
// a post without numbers (deleted there, no permission) is not asked for more
const CAPTURE_LOOKS = 3;
// a day is the shortest period a platform has late numbers for
const LATE_FROM_HOURS = 24;
const LATE_GIVE_UP_HOURS = 10 * 24;
const COMPARE_POSTS = 50;
const COMPARE_CURVES = 10;
const COMMENT_CURVE_POINTS = 20;
const SCORECARD_POSTS = 300;
const SCORECARD_EPISODES = 30;
const SCORE_MIN_POSTS = 3;
const BEST_TIME_POSTS = 200;
const BEST_TIME_MIN_POSTS = 10;
const BEST_TIME_MIN_GROUP = 3;
// a platform counts one or the other
const VIEW_KEYS = ['views', 'plays'];
const TOTAL_KEYS = {
  views: VIEW_KEYS,
  likes: ['likes', 'reactions'],
  comments: ['comments'],
  shares: ['shares'],
};

@Injectable()
export class PostMetricsService {
  constructor(
    private _postMetricsRepository: PostMetricsRepository,
    private _postsService: PostsService,
    private _integrationService: IntegrationService,
    private _integrationManager: IntegrationManager,
    private _notificationService: NotificationService,
    private _aiTextsService: AiTextsService
  ) {}

  // Stores the metrics of the posts that reached one of the ages. An age that
  // was missed by too much is skipped, it would not compare. Returns the
  // cursor of the next page, null after the last.
  async capture(cursor?: string) {
    const now = dayjs();
    const posts = await this._postMetricsRepository.getPublishedAround(
      metricHours.map((hours) => ({
        gte: now
          .subtract(this.latest(hours) + LATE_PUBLISH_HOURS, 'hour')
          .toDate(),
        lte: now.subtract(hours, 'hour').toDate(),
      })),
      CAPTURE_PAGE,
      cursor
    );
    const captured = await this._postMetricsRepository.getCaptured(
      posts.map((p) => p.id)
    );

    for (const post of posts) {
      const age = now.diff(this.publishedAt(post), 'hour', true);
      const hours = metricHours.find((p) => age >= p && age <= this.latest(p));
      if (
        !hours ||
        captured.some(
          (row) =>
            row.postId === post.id &&
            row.hours === hours &&
            this.isOfPublication(row, post)
        )
      ) {
        continue;
      }

      const key = `post-metrics:${post.id}:${hours}:${+this.publishedAt(post)}`;
      const looks = Number(await ioRedis.get(key)) || 0;
      if (looks >= CAPTURE_LOOKS) {
        continue;
      }
      await ioRedis.set(key, String(looks + 1), 'EX', 4 * 24 * 60 * 60);

      try {
        const analytics = await this._postsService.checkPostAnalytics(
          post.organizationId,
          post.id,
          30,
          false,
          true
        );
        // the value of a late metric is not final yet, complete() adds it
        const metrics = this.kept(
          (Array.isArray(analytics) ? analytics : []).filter(
            (metric) => !metric.delayed && !metric.curve
          )
        );
        if (!metrics.length) {
          continue;
        }

        await this._postMetricsRepository.save({
          organizationId: post.organizationId,
          integrationId: post.integrationId,
          postId: post.id,
          hours,
          metrics: JSON.stringify(metrics),
          completedAt:
            hours >= LATE_FROM_HOURS &&
            this._integrationManager.getSocialIntegration(
              post.integration.providerIdentifier
            )?.delayedPostAnalytics
              ? null
              : new Date(),
        });
      } catch (err) {
        console.error(
          `Could not capture the metrics of post ${post.id}:`,
          (err as Error)?.message
        );
      }
    }

    return posts.length === CAPTURE_PAGE ? posts[posts.length - 1].id : null;
  }

  // Adds the numbers a platform is days late with to the ages that wait for
  // them. Returns the cursor of the next page, null after the last.
  async complete(cursor?: string) {
    const now = dayjs();
    const rows = await this._postMetricsRepository.getIncomplete(
      CAPTURE_PAGE,
      cursor
    );
    const posts = await this._postMetricsRepository.getPublications(
      rows.map((row) => row.postId)
    );

    for (const row of rows) {
      const post = posts.find((p) => p.id === row.postId);
      const provider =
        post &&
        this._integrationManager.getSocialIntegration(
          post.integration.providerIdentifier
        );
      if (
        !provider?.delayedPostAnalytics ||
        !this.isOfPublication(row, post!)
      ) {
        await this._postMetricsRepository.complete(
          row.id,
          row.metrics,
          new Date()
        );
        continue;
      }

      const age = now.diff(this.publishedAt(post!), 'hour', true);
      const due = row.hours + (provider.delayedAnalyticsHours || 0);
      if (age < due) {
        continue;
      }

      const key = `post-metrics-late:${row.id}`;
      if (await ioRedis.get(key)) {
        continue;
      }
      await ioRedis.set(key, '1', 'EX', 23 * 60 * 60);

      const { disabled, refreshNeeded, inBetweenSteps } = post!.integration;
      let added: PostMetric[] = [];
      let missing = true;
      try {
        const late =
          disabled || refreshNeeded || inBetweenSteps
            ? undefined
            : await this._postsService.delayedPostAnalytics(
                row.organizationId,
                row.postId,
                row.hours
              );
        added = this.kept(late?.metrics || []);
        missing = !late || late.missing;
      } catch (err) {
        console.error(
          `Could not complete the metrics of post ${row.postId}:`,
          (err as Error)?.message
        );
      }

      const done = !missing || age >= due + LATE_GIVE_UP_HOURS;
      if (!added.length && !done) {
        continue;
      }

      const name = (metric: PostMetric) => metric.key || metric.label;
      await this._postMetricsRepository.complete(
        row.id,
        JSON.stringify([
          ...(JSON.parse(row.metrics) as PostMetric[]).filter(
            (metric) => !added.some((p) => name(p) === name(metric))
          ),
          ...added,
        ]),
        done ? new Date() : null
      );
    }

    return rows.length === CAPTURE_PAGE ? rows[rows.length - 1].id : null;
  }

  // What is stored of the metrics of a platform
  private kept(analytics: AnalyticsData[]): PostMetric[] {
    return analytics.flatMap((metric) => {
      const curve = (metric.curve || []).map(({ position, value }) => ({
        position,
        value: +value.toFixed(3),
      }));
      const value = curve.length
        ? +(
            curve.reduce((all, point) => all + point.value, 0) / curve.length
          ).toFixed(3)
        : +(metric.total || NaN);
      return Number.isFinite(value)
        ? [
            {
              key: metric.key,
              label: metric.label,
              value,
              ...(metric.average ? { average: true } : {}),
              ...(metric.ratio ? { ratio: true } : {}),
              ...(metric.curveSeconds ? { seconds: metric.curveSeconds } : {}),
              ...(curve.length ? { curve } : {}),
            },
          ]
        : [];
    });
  }

  private latest(hours: number) {
    return hours + Math.max(2, hours * 0.1);
  }

  private publishedAt(post: { publishedAt: Date | null; publishDate: Date }) {
    return post.publishedAt || post.publishDate;
  }

  // the numbers from before a post was published again are not of this one
  private isOfPublication(
    row: { createdAt: Date },
    post: { publishedAt: Date | null; publishDate: Date }
  ) {
    return row.createdAt >= this.publishedAt(post);
  }

  async history(orgId: string, postId: string) {
    const [post] = await this._postMetricsRepository.getPosts(orgId, [postId]);
    if (!post) {
      return [];
    }

    return (await this._postMetricsRepository.getPostRows(orgId, postId))
      .filter((row) => this.isOfPublication(row, post))
      .map((row) => ({
        hours: row.hours,
        capturedAt: row.createdAt,
        waiting: !row.completedAt,
        metrics: JSON.parse(row.metrics) as PostMetric[],
      }));
  }

  // The posts of a channel at the same age, newest first
  async compare(orgId: string, integrationId: string, hours: number) {
    const posts = (
      await this.channelPosts(orgId, integrationId, hours, COMPARE_POSTS)
    ).map(({ publishedAt, content, metrics, ...post }) => ({
      ...post,
      content: this.excerpt(content),
      metrics: metrics.filter((metric) => !metric.curve),
      retention: metrics.find((metric) => metric.curve),
    }));
    const metrics = groupBy(
      posts.flatMap((post) => post.metrics),
      (metric) => metric.key || metric.label
    );
    const watched = posts.filter((post) => post.retention);

    return {
      hours,
      medians: Object.values(metrics).map((list) => ({
        ...list[0],
        value: this.median(list.map((metric) => metric.value)),
      })),
      posts: posts.map(({ retention, ...post }) => post),
      // how much of the audience is still there along the videos
      retention: {
        median: Object.entries(
          groupBy(
            watched.flatMap((post) => post.retention!.curve!),
            'position'
          )
        )
          .map(([position, points]) => ({
            position: +position,
            value: this.median(points.map((point) => point.value)),
          }))
          .sort((a, b) => a.position - b.position),
        posts: watched
          .slice(0, COMPARE_CURVES)
          .map(({ id, content, publishDate, retention }) => ({
            id,
            content,
            publishDate,
            seconds: retention!.seconds,
            curve: retention!.curve,
          })),
      },
    };
  }

  // One row for every episode, the posts made together for several channels,
  // newest first. The score is how its views compare with the median of the
  // same channels: 1 is a usual episode.
  async scorecard(orgId: string, hours: number) {
    return {
      hours,
      episodes: await this.withTitles(
        orgId,
        (await this.episodes(orgId, hours)).slice(0, SCORECARD_EPISODES)
      ),
    };
  }

  private async episodes(orgId: string, hours: number) {
    const rows = await this._postMetricsRepository.getLatestRows(
      orgId,
      hours,
      SCORECARD_POSTS
    );
    const all = await this._postMetricsRepository.getEpisodePosts(
      orgId,
      rows.map((row) => row.postId)
    );
    const posts = rows.flatMap((row) => {
      const post = all.find((p) => p.id === row.postId);
      if (!post || !this.isOfPublication(row, post)) {
        return [];
      }
      const metrics = (JSON.parse(row.metrics) as PostMetric[]).filter(
        (metric) => !metric.curve
      );
      return [
        {
          ...post,
          metrics,
          capturedAt: row.createdAt,
          waiting: !row.completedAt,
          views: this.total([metrics], VIEW_KEYS),
        },
      ];
    });
    const usual = mapValues(
      groupBy(
        posts.filter((post) => post.views !== null),
        (post) => post.integration.id
      ),
      (list) =>
        list.length < SCORE_MIN_POSTS
          ? 0
          : this.median(list.map((post) => post.views!))
    );
    const score = (list: typeof posts) => {
      const scored = list.filter(
        (post) => post.views !== null && usual[post.integration.id]
      );
      return scored.length
        ? +(
            scored.reduce((sum, post) => sum + post.views!, 0) /
            scored.reduce((sum, post) => sum + usual[post.integration.id], 0)
          ).toFixed(2)
        : null;
    };

    return Object.entries(
      groupBy(posts, (post) => post.batchId || post.id)
    ).map(([id, list]) => ({
      id,
      content: list[0].content,
      publishDate: list[0].publishDate,
      capturedAt: list[list.length - 1].capturedAt,
      score: score(list),
      totals: mapValues(TOTAL_KEYS, (keys) =>
        this.total(
          list.map((post) => post.metrics),
          keys
        )
      ),
      channels: list.map((post) => ({
        postId: post.id,
        integration: post.integration,
        releaseURL: post.releaseURL,
        views: post.views,
        score: score([post]),
        waiting: post.waiting,
        metrics: post.metrics,
      })),
    }));
  }

  // Settings can hold a whole captions file, only those of the episodes that
  // are shown are read, and only their title is given out
  private async withTitles(
    orgId: string,
    episodes: Awaited<ReturnType<PostMetricsService['episodes']>>
  ) {
    const settings = await this._postMetricsRepository.getPostSettings(
      orgId,
      episodes.flatMap(({ channels }) => channels.map((post) => post.postId))
    );

    return episodes.map(({ content, ...episode }) => ({
      ...episode,
      title:
        episode.channels
          .map(({ postId }) =>
            this.titleOf(settings.find((post) => post.id === postId)?.settings)
          )
          .find(Boolean) || this.excerpt(content),
    }));
  }

  // Tells every organization on Monday how the episodes of the week did in
  // their first day. Returns the cursor of the next page, null after the last.
  async weeklySummaries(cursor?: string) {
    const now = dayjs.utc();
    // from Monday six to Monday six, a late run neither skips nor repeats
    const until = now.startOf('day').hour(6);
    if (now.day() !== 1 || now.isBefore(until)) {
      return null;
    }

    const since = until.subtract(7, 'day');
    const organizations = await this._postMetricsRepository.getOrganizations(
      24,
      since.toDate(),
      until.toDate(),
      CAPTURE_PAGE,
      cursor
    );

    for (const orgId of organizations) {
      const key = `weekly-summary:${orgId}:${until.format('YYYY-MM-DD')}`;
      // a restart while it is written costs an hour, not the week
      if (!(await ioRedis.set(key, '1', 'EX', 10 * 60, 'NX'))) {
        continue;
      }

      let summary: Awaited<ReturnType<PostMetricsService['weeklySummary']>>;
      try {
        const written = await this.weeklySummary(orgId, since, until);
        await ioRedis.set(key, '1', 'EX', 2 * 24 * 60 * 60);
        summary = written;
      } catch (err) {
        await ioRedis.del(key);
        console.error(
          `Could not write the weekly summary of ${orgId}:`,
          (err as Error)?.message
        );
      }

      // not sent again when it fails: a part of the users may have it already
      if (summary) {
        await this._notificationService
          .inAppNotification(
            orgId,
            summary.subject,
            summary.message,
            true,
            false,
            'info'
          )
          .catch((err) =>
            console.error(
              `Could not send the weekly summary of ${orgId}:`,
              err?.message
            )
          );
      }
    }

    return organizations.length === CAPTURE_PAGE
      ? organizations[organizations.length - 1]
      : null;
  }

  private async weeklySummary(
    orgId: string,
    since: dayjs.Dayjs,
    until: dayjs.Dayjs
  ) {
    const episodes = (await this.episodes(orgId, 24))
      .filter(
        ({ capturedAt, totals }) =>
          !since.isAfter(capturedAt) &&
          until.isAfter(capturedAt) &&
          totals.views !== null
      )
      .sort((a, b) => b.totals.views! - a.totals.views!);
    if (!episodes.length) {
      return undefined;
    }

    const count = (views: number) => new Intl.NumberFormat('en').format(views);
    const top = await this.withTitles(orgId, episodes.slice(0, 5));
    const best = top.map(({ title, totals, score, channels }) => {
      const url = channels.find((p) => p.releaseURL)?.releaseURL;
      // the same text is the html of the e-mail
      return `"${title.replace(/[<>]/g, '')}": ${count(totals.views!)} views${
        score ? `, ${score}x your usual` : ''
      }${url ? ` ${url}` : ''}`;
    });
    const comment = await this.weekComment(orgId, top);

    return {
      subject: `Your week: ${episodes.length} post${
        episodes.length === 1 ? '' : 's'
      } with ${count(
        episodes.reduce((sum, { totals }) => sum + totals.views!, 0)
      )} views`,
      message: `How your posts of the week did in their first day, the best first. ${best.join(
        ' · '
      )}${comment ? ` · ${comment}` : ''} · All of them ${
        process.env.FRONTEND_URL
      }/analytics`,
    };
  }

  // What the numbers of the best posts say. Nothing when nobody can write it,
  // the summary goes out without it.
  private async weekComment(
    orgId: string,
    episodes: Awaited<ReturnType<PostMetricsService['withTitles']>>
  ) {
    try {
      const channels = await Promise.all(
        uniq(
          episodes.flatMap((episode) =>
            episode.channels.map((post) => post.integration.id)
          )
        ).map((id) => this.compare(orgId, id, 24))
      );

      return await this._aiTextsService.weekComment(
        orgId,
        episodes.map((episode) => ({
          title: episode.title,
          timesUsual: episode.score,
          ...episode.totals,
          watching: channels
            .flatMap(({ retention: { posts, median } }) =>
              posts
                .filter(({ id }) =>
                  episode.channels.some((post) => post.postId === id)
                )
                .map((video) =>
                  // a few posts do not say what is usual
                  this.watching(
                    video,
                    posts.length < SCORE_MIN_POSTS ? [] : median
                  )
                )
            )
            .find((list) => list.length),
        }))
      );
    } catch (err) {
      const code =
        err instanceof HttpException
          ? (err.getResponse() as { code?: string }).code
          : (err as Error)?.message;
      if (code !== 'ai_not_configured') {
        console.warn(`The weekly summary of ${orgId} has no comment:`, code);
      }
      return '';
    }
  }

  // The retention of a video as whole numbers at a few of its seconds
  private watching(
    { seconds, curve }: { seconds?: number; curve?: PostMetric['curve'] },
    usual: NonNullable<PostMetric['curve']>
  ) {
    const points = curve || [];
    const step = Math.ceil(points.length / COMMENT_CURVE_POINTS);
    const percent = (value?: number) =>
      value === undefined ? undefined : Math.round(value * 100);
    return !seconds
      ? []
      : points
          .filter((_, index) => index % step === 0)
          .map(({ position, value }) => ({
            second: Math.round(position * seconds),
            percent: percent(value),
            usual: percent(usual.find((p) => p.position === position)?.value),
          }));
  }

  private titleOf(settings?: string | null) {
    try {
      return String(JSON.parse(settings || '{}').title || '');
    } catch (err) {
      return '';
    }
  }

  // by characters, so an emoji or a styled letter is never cut in half
  private excerpt(content: string | null) {
    return Array.from(stripHtmlValidation('normal', content || '', true))
      .slice(0, 200)
      .join('');
  }

  // null when none of the channels has the number
  private total(channels: PostMetric[][], keys: string[]) {
    const values = channels.flatMap((metrics) => {
      // not every channel sends a key
      const metric = metrics.find((p) =>
        keys.includes(p.key || p.label.toLowerCase())
      );
      return metric ? [metric.value] : [];
    });
    return values.length ? values.reduce((sum, value) => sum + value, 0) : null;
  }

  // The first day of the posts of a channel by the hour and the weekday they
  // went out. The median, so one episode that took off does not decide.
  async bestTimes(orgId: string, integrationId: string, timezone: string) {
    const posts = (
      await this.channelPosts(orgId, integrationId, 24, BEST_TIME_POSTS)
    ).flatMap((post) => {
      const views = this.total([post.metrics], VIEW_KEYS);
      return views === null
        ? []
        : [{ date: dayjs(this.publishedAt(post)).tz(timezone), views }];
    });
    const missing = Math.max(0, BEST_TIME_MIN_POSTS - posts.length);
    const by = (value: (post: (typeof posts)[number]) => number) =>
      missing
        ? []
        : Object.entries(groupBy(posts, value))
            .filter(([, list]) => list.length >= BEST_TIME_MIN_GROUP)
            .map(([group, list]) => ({
              value: +group,
              posts: list.length,
              median: this.median(list.map((post) => post.views)),
            }))
            .sort((a, b) => b.median - a.median);

    return {
      posts: posts.length,
      missing,
      median: this.median(posts.map((post) => post.views)),
      hours: by((post) => post.date.hour()),
      // 0 is Sunday
      weekdays: by((post) => post.date.day()),
    };
  }

  private async channelPosts(
    orgId: string,
    integrationId: string,
    hours: number,
    take: number
  ) {
    if (
      !(await this._integrationService.getIntegrationById(orgId, integrationId))
    ) {
      throw new HttpException(
        { code: 'channel_not_found', message: 'Channel not found' },
        404
      );
    }

    const rows = await this._postMetricsRepository.getChannelRows(
      orgId,
      integrationId,
      hours,
      take
    );
    const posts = await this._postMetricsRepository.getPosts(
      orgId,
      rows.map((row) => row.postId)
    );

    return rows.flatMap((row) => {
      const post = posts.find((p) => p.id === row.postId);
      return post && this.isOfPublication(row, post)
        ? [
            {
              ...post,
              capturedAt: row.createdAt,
              waiting: !row.completedAt,
              metrics: JSON.parse(row.metrics) as PostMetric[],
            },
          ]
        : [];
    });
  }

  private median(values: number[]) {
    const sorted = [...values].sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2
      ? sorted[middle]
      : ((sorted[middle - 1] || 0) + (sorted[middle] || 0)) / 2;
  }
}
