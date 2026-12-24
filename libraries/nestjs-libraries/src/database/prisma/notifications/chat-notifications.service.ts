import { HttpException, Injectable } from '@nestjs/common';
import { createHash } from 'crypto';
import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc';
import timezonePlugin from 'dayjs/plugin/timezone';
import 'dayjs/locale/tr';
import { groupBy, mapValues, uniq, uniqBy } from 'lodash';
import { ChatNotificationsRepository } from '@gitroom/nestjs-libraries/database/prisma/notifications/chat-notifications.repository';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import { IntegrationManager } from '@gitroom/nestjs-libraries/integrations/integration.manager';
import { UnknownOutcome } from '@gitroom/nestjs-libraries/integrations/social.abstract';
import { ChatNotificationsDto } from '@gitroom/nestjs-libraries/dtos/settings/chat.notifications.dto';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import { excerpt, titleOf } from '@gitroom/helpers/utils/post.title';

dayjs.extend(utc);
dayjs.extend(timezonePlugin);

export type ChatNotificationSettings = Omit<ChatNotificationsDto, 'channel'>;

export interface ActiveChatChannel {
  id: string;
  organizationId: string;
  // of a message, a limit of the platform
  maxLength: number;
  settings: ChatNotificationSettings;
}

// `key` is what is told once
export interface ChatMessage {
  key: string;
  text: string;
}

export const CHAT_TIMEZONE = 'Europe/Istanbul';
const DEFAULTS: ChatNotificationSettings = {
  report: false,
  time: '22:30',
  takeoff: false,
  factor: 2,
  slowStart: false,
  emptyDays: false,
  problems: false,
};
// how the settings are called among the other ones of the channel, the names
// are stored: a new one needs a migration of the rows
const ITEMS: Record<
  keyof ChatNotificationSettings,
  { title: string; description: string }
> = {
  report: {
    title: 'Notifications: evening report',
    description: 'Send the posts of the day to this channel',
  },
  time: {
    title: 'Notifications: time of the report',
    description: 'HH:mm in Istanbul',
  },
  takeoff: {
    title: 'Notifications: an episode takes off',
    description: 'Tell when a post has far more views than usual',
  },
  factor: {
    title: 'Notifications: times the usual views',
    description: 'From 1.5 to 10',
  },
  slowStart: {
    title: 'Notifications: an episode starts slowly',
    description: 'Tell when a post has at most half of the usual views',
  },
  emptyDays: {
    title: 'Notifications: empty days',
    description: 'Tell when a day that usually has a post has none',
  },
  problems: {
    title: 'Notifications: problems',
    description: 'Tell when a post failed or will probably fail',
  },
};
const MARKER = ITEMS.report.title;
const SEND_SECONDS = 15;
const CLAIM_SECONDS = 30 * 24 * 60 * 60;
const TITLE_LENGTH = 60;

// what checkUpcomingPosts finds, other texts are of the platform
const PROBLEMS: Record<string, string> = {
  'the channel is no longer connected': 'kanal artık bağlı değil',
  'the channel is disabled': 'kanal devre dışı',
  'the channel has to be reconnected': 'kanalın yeniden bağlanması gerekiyor',
  'the platform no longer accepts the channel, it has to be reconnected':
    'platform kanalı artık kabul etmiyor, yeniden bağlanması gerekiyor',
  'the post is empty': 'gönderi boş',
  'the settings are not valid': 'gönderinin ayarları geçerli değil',
  'the post is too long': 'metin çok uzun',
};

// Messages to the people of an organization in a chat channel of their own.
// It knows no PostsService, which tells its posts at risk here.
@Injectable()
export class ChatNotificationsService {
  constructor(
    private _chatNotificationsRepository: ChatNotificationsRepository,
    private _integrationService: IntegrationService,
    private _integrationManager: IntegrationManager
  ) {}

  async get(orgId: string) {
    const providers = this.providers();
    const channels = await this._chatNotificationsRepository.getChannels(
      orgId,
      providers
    );
    const chosen = channels.find((p) => this.hasSettings(p.additionalSettings));

    return {
      channel: chosen?.id || null,
      ...this.settingsOf(chosen?.additionalSettings),
      // without it no message goes out by itself
      scheduler: !!process.env.RUN_CRON,
      platforms: providers.map((p) => this.platform(p)),
      channels: channels.map((p) => ({
        id: p.id,
        name: p.customName || p.name,
        picture: p.picture,
        identifier: p.providerIdentifier,
        problem: p.disabled
          ? ('disabled' as const)
          : p.refreshNeeded || p.inBetweenSteps
          ? ('reconnect' as const)
          : undefined,
      })),
    };
  }

  async save(orgId: string, { channel, ...settings }: ChatNotificationsDto) {
    const channels = channel
      ? await this._chatNotificationsRepository.getChannels(
          orgId,
          this.providers()
        )
      : [];
    const chosen = channels.find((p) => p.id === channel);
    if (channel && !chosen) {
      throw this.noChannel();
    }

    const shown = channels.find((p) => this.hasSettings(p.additionalSettings));
    if (
      chosen &&
      settings.problems &&
      !this.settingsOf(shown?.additionalSettings).problems
    ) {
      await this.problemsSince(orgId, new Date());
    }

    const before = await this._chatNotificationsRepository.getMarkedChannels(
      orgId,
      MARKER
    );
    await this._chatNotificationsRepository.saveAdditionalSettings(orgId, [
      ...before
        .filter((p) => p.id !== chosen?.id)
        .map((p) => ({
          id: p.id,
          additionalSettings: JSON.stringify(
            this.otherItems(p.additionalSettings)
          ),
        })),
      ...(chosen
        ? [
            {
              id: chosen.id,
              additionalSettings: JSON.stringify([
                ...this.otherItems(chosen.additionalSettings),
                ...Object.entries(ITEMS).map(([key, item]) => ({
                  ...item,
                  type: 'hidden',
                  value: settings[key as keyof ChatNotificationSettings],
                })),
              ]),
            },
          ]
        : []),
    ]);

    return this.get(orgId);
  }

  // The answer of the platform is shown, so nothing is claimed
  async test(orgId: string) {
    const { channel } = await this.get(orgId);
    if (!channel) {
      throw this.noChannel();
    }

    try {
      await this.inTime(
        this._integrationService.sendNotification(
          orgId,
          channel,
          'Deneme mesajı: Bildirimler bu sohbete gelecek.'
        )
      );
    } catch (err) {
      if (err instanceof HttpException) {
        throw err;
      }
      const unknown = err instanceof UnknownOutcome;
      this.log(orgId, err);
      throw new HttpException(
        {
          code: unknown ? 'notification_unknown' : 'notification_failed',
          message: unknown
            ? 'The platform did not answer, look whether the message is there'
            : 'The message could not be sent',
        },
        503
      );
    }
    return { sent: true };
  }

  // The channels that work now, one for an organization
  async activeChannels(orgIds?: string[]): Promise<ActiveChatChannel[]> {
    const channels = await this._chatNotificationsRepository.getActiveChannels(
      MARKER,
      this.providers(),
      orgIds
    );
    return uniqBy(
      channels.filter((p) => this.hasSettings(p.additionalSettings)),
      (p) => p.organizationId
    ).map((p) => ({
      id: p.id,
      organizationId: p.organizationId,
      maxLength: this._integrationManager
        .getSocialIntegration(p.providerIdentifier)
        .maxLength(),
      settings: this.settingsOf(p.additionalSettings),
    }));
  }

  // Sends the messages nobody was told yet as one. After a refusal the next
  // run tries again, a message that may be there is not repeated.
  async tell(
    channel: ActiveChatChannel,
    messages: ChatMessage[]
  ): Promise<'sent' | 'refused' | 'unknown' | 'told'> {
    let late = false;
    const work = async () => {
      const claimed: ChatMessage[] = [];
      try {
        for (const message of messages) {
          if (await this.claim(message.key)) {
            claimed.push(message);
          }
        }
        if (!claimed.length) {
          return 'told' as const;
        }
        // Redis was away for longer than the caller waited
        if (late) {
          await this.release(claimed);
          return 'refused' as const;
        }

        await this._integrationService.sendNotification(
          channel.organizationId,
          channel.id,
          this.fit(claimed.map((p) => p.text).join('\n\n'), channel.maxLength)
        );
        return 'sent' as const;
      } catch (err) {
        this.log(channel.organizationId, err);
        if (err instanceof UnknownOutcome) {
          return 'unknown' as const;
        }
        await this.release(claimed);
        return 'refused' as const;
      }
    };

    return this.inTime(work()).catch((err) => {
      late = true;
      this.log(channel.organizationId, err);
      return 'unknown' as const;
    });
  }

  async told(key: string) {
    return !!(await ioRedis.get(this.claimKey(key)));
  }

  // True for the first one that asks
  async claim(key: string) {
    return !!(await ioRedis.set(
      this.claimKey(key),
      '1',
      'EX',
      CLAIM_SECONDS,
      'NX'
    ));
  }

  // From when on the problems are told: since they were switched on, or since
  // the first look when nobody knows that. Kept where the claims are, so without
  // those nothing old is told a second time.
  async problemsSince(orgId: string, from?: Date) {
    const key = `chat-notification:problems-since:${orgId}`;
    const since =
      from?.toISOString() ||
      (await ioRedis.get(key)) ||
      new Date().toISOString();
    await ioRedis.set(key, since, 'EX', CLAIM_SECONDS);
    return new Date(since);
  }

  // The planned posts that will probably fail. The check that found them goes
  // on whatever happens here.
  async atRisk(
    posts: {
      id: string;
      organizationId: string;
      publishDate: Date;
      problems: string[];
    }[]
  ) {
    if (!posts.length) {
      return;
    }

    const byOrganization = groupBy(posts, (p) => p.organizationId);
    await this.inTime(
      (async () => {
        const channels = await this.activeChannels(Object.keys(byOrganization));
        await Promise.all(
          channels
            .filter((p) => p.settings.problems)
            .map((channel) =>
              this.tellAtRisk(
                channel,
                byOrganization[channel.organizationId]
              ).catch((err) => this.log(channel.organizationId, err))
            )
        );
      })()
    ).catch((err) => this.log('of the posts at risk', err));
  }

  private async tellAtRisk(
    channel: ActiveChatChannel,
    posts: Parameters<ChatNotificationsService['atRisk']>[0]
  ) {
    const labels = await this.labels(
      channel.organizationId,
      posts.map((p) => p.id)
    );
    await this.tell(
      channel,
      posts.map(({ id, publishDate, problems }) => ({
        key: `at-risk:${id}:${createHash('sha256')
          .update(JSON.stringify([publishDate, problems]))
          .digest('hex')
          .slice(0, 16)}`,
        text: `⚠️ ${labels[id]} çıkmayabilir · ${this.time(
          publishDate,
          'D MMMM HH.mm'
        )}\nNeden: ${problems.map((p) => this.problem(p)).join('; ')}`,
      }))
    );
  }

  private problem(text: string) {
    return (
      PROBLEMS[text] ||
      text.replace(/^the file (.+) is missing$/, '$1 dosyası bulunamıyor')
    );
  }

  // How the messages call the posts: their channel and the title the
  // scorecard shows
  async labels(orgId: string, ids: string[]): Promise<Record<string, string>> {
    const posts = await this._chatNotificationsRepository.getPostTexts(
      orgId,
      uniq(ids)
    );
    const batches = uniq(posts.flatMap((p) => p.batchId || []));
    const siblings = batches.length
      ? await this._chatNotificationsRepository.getBatchSettings(orgId, batches)
      : [];

    return Object.fromEntries(
      posts.map((post) => {
        const title =
          titleOf(post.settings) ||
          siblings
            .filter((p) => post.batchId && p.batchId === post.batchId)
            .map((p) => titleOf(p.settings))
            .find(Boolean) ||
          excerpt(post.content);
        return [
          post.id,
          `${this.channelLabel(post.integration)}: ${
            this.oneLine(title) || 'başlıksız gönderi'
          }`,
        ];
      })
    );
  }

  channelLabel(channel: {
    name: string;
    customName: string | null;
    providerIdentifier: string;
  }) {
    return `${this.oneLine(
      channel.customName || channel.name
    )} (${this.platform(channel.providerIdentifier)})`;
  }

  time(date: Date, format: string) {
    return dayjs(date).tz(CHAT_TIMEZONE).locale('tr').format(format);
  }

  log(orgId: string, err: unknown) {
    // the text of an error can hold the address of a platform with its token
    console.error(
      `Chat notification failed (${orgId}):`,
      (err instanceof HttpException && (err.getResponse() as any)?.code) ||
        (err as Error)?.name
    );
  }

  private oneLine(text: string) {
    const characters = Array.from(text.replace(/\s+/g, ' ').trim());
    return characters.length > TITLE_LENGTH
      ? `${characters.slice(0, TITLE_LENGTH).join('').trim()}…`
      : characters.join('');
  }

  // Cut at a line to what the platform takes
  private fit(text: string, limit: number) {
    if (text.length <= limit) {
      return text;
    }

    const lines = text.split('\n');
    const cut = (kept: number) => {
      // the empty lines between the messages are no lines to a reader
      const left = lines.slice(kept).filter((p) => p.trim()).length;
      return `${lines.slice(0, kept).join('\n').trimEnd()}${
        left ? `\n… ${left} satır daha var` : ''
      }`;
    };
    for (let kept = lines.length - 1; kept > 0; kept--) {
      if (cut(kept).length <= limit) {
        return cut(kept);
      }
    }

    // not even the first line fits, an emoji of it is never cut in half
    const first = Array.from(lines[0]);
    while (first.length && cut(1).length > limit) {
      first.pop();
      lines[0] = `${first.join('')}…`;
    }
    return cut(1);
  }

  private async release(messages: ChatMessage[]) {
    if (messages.length) {
      await ioRedis.del(...messages.map((p) => this.claimKey(p.key)));
    }
  }

  private claimKey(key: string) {
    return `chat-notification:${key}`;
  }

  // Redis, the database and the platform can all keep a caller waiting
  private inTime<T>(work: Promise<T>) {
    return this._integrationService.inTime(
      work,
      SEND_SECONDS,
      new UnknownOutcome('chat', 'timeout')
    );
  }

  private noChannel() {
    return new HttpException(
      { code: 'channel_not_found', message: 'Channel not found' },
      404
    );
  }

  private providers() {
    return this._integrationManager
      .getAllowedSocialsIntegrations()
      .filter(
        (p) =>
          !!this._integrationManager.getSocialIntegration(p)?.sendNotification
      );
  }

  private platform(identifier: string) {
    return (
      this._integrationManager.getSocialIntegration(identifier)?.name ||
      identifier
    ).split('\n')[0];
  }

  private items(
    additionalSettings?: string | null
  ): { title: string; type: string; value: any }[] {
    try {
      const items = JSON.parse(additionalSettings || '[]');
      return Array.isArray(items) ? items : [];
    } catch (err) {
      return [];
    }
  }

  private otherItems(additionalSettings?: string | null) {
    const own = Object.values(ITEMS).map((p) => p.title);
    return this.items(additionalSettings).filter((p) => !own.includes(p.title));
  }

  // Every member can save the settings window of a channel, only an admin these.
  // The window stores nothing hidden.
  private hiddenItems(additionalSettings?: string | null) {
    return this.items(additionalSettings).filter((p) => p.type === 'hidden');
  }

  private hasSettings(additionalSettings?: string | null) {
    return this.hiddenItems(additionalSettings).some((p) => p.title === MARKER);
  }

  private settingsOf(
    additionalSettings?: string | null
  ): ChatNotificationSettings {
    const items = this.hiddenItems(additionalSettings);
    return mapValues(
      DEFAULTS,
      (usual, key) =>
        items.find(
          (p) => p.title === ITEMS[key as keyof ChatNotificationSettings].title
        )?.value ?? usual
    );
  }
}
