import {
  forwardRef,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
} from '@nestjs/common';
import { IntegrationRepository } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.repository';
import { IntegrationManager } from '@gitroom/nestjs-libraries/integrations/integration.manager';
import {
  AnalyticsData,
  ChannelComment,
  ChannelReply,
  ChannelVideo,
  SocialProvider,
} from '@gitroom/nestjs-libraries/integrations/social/social.integrations.interface';
import { Integration, Organization } from '@prisma/client';
import { NotificationService } from '@gitroom/nestjs-libraries/database/prisma/notifications/notification.service';
import dayjs from 'dayjs';
import { timer } from '@gitroom/helpers/utils/timer';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import { automationsEnabled } from '@gitroom/helpers/utils/automations.enabled';
import {
  BadBody,
  Disconnect,
  NotEnoughScopes,
  RefreshToken,
  UnknownOutcome,
  refusalMessage,
} from '@gitroom/nestjs-libraries/integrations/social.abstract';
import { IntegrationTimeDto } from '@gitroom/nestjs-libraries/dtos/integrations/integration.time.dto';
import { UploadFactory } from '@gitroom/nestjs-libraries/upload/upload.factory';
import { PlugDto } from '@gitroom/nestjs-libraries/dtos/plugs/plug.dto';
import { difference, groupBy, last, orderBy, sumBy, uniq } from 'lodash';
import utc from 'dayjs/plugin/utc';
import { AutopostRepository } from '@gitroom/nestjs-libraries/database/prisma/autopost/autopost.repository';
import { RefreshIntegrationService } from '@gitroom/nestjs-libraries/integrations/refresh.integration.service';
import { TemporalService } from 'nestjs-temporal-core';
import { randomBytes } from 'crypto';
import { ApplicationFailure } from '@temporalio/common';
import {
  EncryptionService,
  integrationEncryptedFields,
} from '@gitroom/nestjs-libraries/services/encryption.service';

dayjs.extend(utc);

const VIEWERS_DAYS = 90;
// of the views, less is worth no translation
const LANGUAGE_MIN_SHARE = 0.01;

@Injectable()
export class IntegrationService {
  private storage = UploadFactory.createStorage();
  constructor(
    private _integrationRepository: IntegrationRepository,
    private _autopostsRepository: AutopostRepository,
    private _integrationManager: IntegrationManager,
    private _notificationService: NotificationService,
    @Inject(forwardRef(() => RefreshIntegrationService))
    private _refreshIntegrationService: RefreshIntegrationService,
    private _temporalService: TemporalService,
    private _encryptionService: EncryptionService
  ) {}

  async changeActiveCron(orgId: string) {
    const data = await this._autopostsRepository.getAutoposts(orgId);

    for (const item of data.filter((f) => f.active)) {
      try {
        await this._temporalService.terminateWorkflow(`autopost-${item.id}`);
      } catch (err) {}
    }

    return true;
  }

  getMentions(platform: string, q: string) {
    return this._integrationRepository.getMentions(platform, q);
  }

  insertMentions(
    platform: string,
    mentions: { name: string; username: string; image: string }[]
  ) {
    return this._integrationRepository.insertMentions(platform, mentions);
  }

  async setTimes(
    orgId: string,
    integrationId: string,
    times: IntegrationTimeDto
  ) {
    return this._integrationRepository.setTimes(orgId, integrationId, times);
  }

  // The hidden ones belong to another screen and stay as they are stored
  async updateProviderSettings(
    org: string,
    id: string,
    additionalSettings: string
  ) {
    const stored = await this._integrationRepository.getIntegrationById(
      org,
      id
    );

    return this._integrationRepository.updateProviderSettings(
      org,
      id,
      JSON.stringify([
        ...JSON.parse(additionalSettings).filter(
          (p: { type: string }) => p.type !== 'hidden'
        ),
        ...JSON.parse(stored?.additionalSettings || '[]').filter(
          (p: { type: string }) => p.type === 'hidden'
        ),
      ])
    );
  }

  checkPreviousConnections(org: string, id: string) {
    return this._integrationRepository.checkPreviousConnections(org, id);
  }

  async createOrUpdateIntegration(
    additionalSettings:
      | {
          title: string;
          description: string;
          type: 'checkbox' | 'text' | 'textarea';
          value: any;
          regex?: string;
        }[]
      | undefined,
    oneTimeToken: boolean,
    org: string,
    name: string,
    picture: string | undefined,
    type: 'article' | 'social',
    internalId: string,
    provider: string,
    token: string,
    refreshToken = '',
    expiresIn?: number,
    username?: string,
    isBetweenSteps = false,
    refresh?: string,
    timezone?: number,
    customInstanceDetails?: string,
    rootInternalId?: string,
    expectedRootInternalId?: string | null
  ) {
    const uploadedPicture = picture
      ? picture?.indexOf('imagedelivery.net') > -1
        ? picture
        : await this.storage.uploadSimple(picture).catch((err) => {
            console.log('Failed to upload profile picture:', err?.message);
            return undefined;
          })
      : undefined;

    return this._integrationRepository.createOrUpdateIntegration(
      additionalSettings,
      oneTimeToken,
      org,
      name,
      uploadedPicture,
      type,
      internalId,
      provider,
      token,
      refreshToken,
      expiresIn,
      username,
      isBetweenSteps,
      refresh,
      timezone,
      customInstanceDetails,
      rootInternalId,
      expectedRootInternalId
    );
  }

  saveScopes(org: string, id: string, scopes: string[]) {
    return this._integrationRepository.saveScopes(org, id, scopes);
  }

  // Channels connected before their permissions were saved: the platform is
  // asked what their token has, in the background and once a day at most per
  // channel, so a channel that already has a permission is not asked to
  // reconnect for it. Only when a feature needs them (automations).
  async fillMissingScopes(
    org: string,
    integrations: Pick<
      Integration,
      'id' | 'scopes' | 'providerIdentifier' | 'disabled' | 'refreshNeeded'
    >[]
  ) {
    if (!automationsEnabled()) {
      return;
    }

    for (const integration of integrations) {
      if (
        integration.scopes ||
        integration.disabled ||
        integration.refreshNeeded ||
        !this._integrationManager.getSocialIntegration(
          integration.providerIdentifier
        )?.grantedScopes
      ) {
        continue;
      }

      try {
        if (
          !(await ioRedis.set(
            `fill_scopes:${integration.id}`,
            '1',
            'EX',
            86400,
            'NX'
          ))
        ) {
          continue;
        }

        const full = await this._integrationRepository.getIntegrationById(
          org,
          integration.id
        );
        if (!full || full.scopes || full.deletedAt) {
          continue;
        }

        const scopes = await this._integrationManager.getSocialIntegration(
          full.providerIdentifier
        ).grantedScopes!(full);
        if (scopes?.length) {
          await this._integrationRepository.fillScopes(org, full.id, scopes);
        }
      } catch (err) {
        /** tried again tomorrow **/
      }
    }
  }

  // The permissions a channel has: the ones it was connected with, or for
  // channels connected before they were saved, the required ones (a connect
  // without them fails) except those a reconnect feature needs: these were
  // added after it was connected
  getGrantedScopes(integration: Pick<Integration, 'scopes' | 'providerIdentifier'>) {
    try {
      const scopes = JSON.parse(integration.scopes || 'null');
      if (Array.isArray(scopes)) {
        return scopes as string[];
      }
    } catch (err) {
      /** saved before **/
    }

    const provider = this._integrationManager.getSocialIntegration(
      integration.providerIdentifier
    );
    return (provider?.scopes || []).filter(
      (scope) =>
        !(provider?.features || []).some(
          (feature) =>
            feature.pages?.length && feature.scopes.includes(scope)
        )
    );
  }

  // A channel that works but would gain features from a reconnect
  reconnectSuggested(
    integration: Pick<
      Integration,
      | 'scopes'
      | 'providerIdentifier'
      | 'disabled'
      | 'refreshNeeded'
      | 'inBetweenSteps'
      | 'internalId'
      | 'rootInternalId'
    >
  ) {
    return (
      !integration.disabled &&
      !integration.refreshNeeded &&
      !this.needsPageSelection(
        integration,
        this._integrationManager.getSocialIntegration(
          integration.providerIdentifier
        )
      ) &&
      !!this.missingFeatures(integration).length
    );
  }

  // The features a reconnect would add to a channel
  missingFeatures(integration: Pick<Integration, 'scopes' | 'providerIdentifier'>) {
    const granted = this.getGrantedScopes(integration);
    return (
      this._integrationManager.getSocialIntegration(
        integration.providerIdentifier
      )?.features || []
    )
      .filter(
        (feature) =>
          feature.pages?.length &&
          !feature.scopes.every((s) => granted.includes(s))
      )
      .map(({ key, title, description, pages }) => ({
        key,
        title,
        description,
        pages,
      }));
  }

  updateIntegrationGroup(org: string, id: string, group: string) {
    return this._integrationRepository.updateIntegrationGroup(org, id, group);
  }

  updateOnCustomerName(org: string, id: string, name: string) {
    return this._integrationRepository.updateOnCustomerName(org, id, name);
  }

  getIntegrationsList(org: string) {
    return this._integrationRepository.getIntegrationsList(org);
  }

  getChannelHealth(org: string, includeDeleted = false) {
    return this._integrationRepository.getChannelHealth(org, includeDeleted);
  }

  // Only for providers that cannot post without a selected page: the channel
  // is still in between steps, or its internalId still equals the account id
  // because a token refresh flipped inBetweenSteps off
  needsPageSelection(
    integration: Pick<
      Integration,
      'inBetweenSteps' | 'internalId' | 'rootInternalId'
    >,
    provider: SocialProvider
  ) {
    return (
      !!provider?.pageRequiredToPost &&
      (integration.inBetweenSteps ||
        (!!integration.rootInternalId &&
          integration.internalId === integration.rootInternalId &&
          !provider.isPageId?.(integration.internalId)))
    );
  }

  getIntegrationForOrder(id: string, order: string, user: string, org: string) {
    return this._integrationRepository.getIntegrationForOrder(
      id,
      order,
      user,
      org
    );
  }

  updateCustomName(org: string, id: string, name: string) {
    return this._integrationRepository.updateCustomName(org, id, name);
  }

  updateNameAndUrl(id: string, name: string, url: string) {
    return this._integrationRepository.updateNameAndUrl(id, name, url);
  }

  getIntegrationById(org: string, id: string) {
    return this._integrationRepository.getIntegrationById(org, id);
  }

  getIntegrationByInternalId(org: string, internalId: string) {
    return this._integrationRepository.getIntegrationByInternalId(
      org,
      internalId
    );
  }

  // Adds captions to a video that is already published (by Postiz or not),
  // with the stored token of the channel. Operator commands give no
  // organization; the code of a refusal is what the app shows
  async uploadCaptions(
    id: string,
    videoId: string,
    captions: { srt: string; language: string; name?: string },
    orgId?: string
  ) {
    const { integration, provider } = await this.channelWith(
      orgId,
      id,
      'uploadCaptions',
      { code: 'captions_not_supported', message: 'take no caption files' }
    );
    const accessToken = await this.channelToken(integration, provider);

    return provider.uploadCaptions!(
      accessToken,
      videoId,
      captions,
      integration
    );
  }

  // An active channel, of the organization when there is one, whose platform
  // has the method. The code of a refusal is what the app shows
  private async channelWith(
    orgId: string | undefined,
    id: string,
    method: keyof SocialProvider,
    refusal: { code: string; message: string }
  ) {
    const integration =
      await this._integrationRepository.getActiveIntegrationById(id, orgId);
    if (!integration) {
      throw new HttpException(
        { code: 'channel_not_found', message: 'Channel not found' },
        404
      );
    }

    const provider = this._integrationManager.getSocialIntegration(
      integration.providerIdentifier
    );
    if (!provider?.[method]) {
      throw new HttpException(
        {
          code: refusal.code,
          message: `${integration.providerIdentifier} channels ${refusal.message}`,
        },
        400
      );
    }
    this.refuseUnavailableChannel(integration);

    return { integration, provider };
  }

  // Calls the platform with the stored token, and once more with a new one
  // when it is refused
  private async callChannel<T>(
    integration: Integration,
    provider: SocialProvider,
    refused: string,
    call: (token: string) => Promise<T>
  ): Promise<T> {
    try {
      return await call(await this.channelToken(integration, provider)).catch(
        async (err) => {
          if (!(err instanceof RefreshToken)) {
            throw err;
          }
          return call(await this.channelToken(integration, provider, true));
        }
      );
    } catch (err) {
      // the platform still limits the rate after the retries of this.fetch
      if (
        err instanceof BadBody &&
        /rate_limit_exceeded|Rate limit|Too Many Requests/.test(
          JSON.stringify(err.details)
        )
      ) {
        throw new HttpException(
          {
            code: 'rate_limited',
            message:
              'The platform limits the requests of this channel, try again in a few minutes',
          },
          429
        );
      }
      if (err instanceof RefreshToken || err instanceof Disconnect) {
        throw new HttpException(
          {
            code: 'channel_unavailable',
            message: 'The platform refused the token, reconnect the channel',
          },
          400
        );
      }
      if (err instanceof BadBody) {
        throw new HttpException(
          { code: refused, message: refusalMessage(err) },
          400
        );
      }
      throw err;
    }
  }

  // The videos of a channel of the organization as the platform lists them,
  // kept an hour like the channel analytics
  async channelVideos(
    orgId: string,
    id: string,
    days: number
  ): Promise<ChannelVideo[]> {
    const { integration, provider } = await this.channelWith(
      orgId,
      id,
      'channelVideos',
      { code: 'unsupported_provider', message: 'do not list their videos' }
    );

    const key = `integration:${orgId}:${id}:videos:${days}`;
    const cached = await ioRedis.get(key);
    if (cached) {
      return JSON.parse(cached);
    }

    const videos = await this.callChannel(
      integration,
      provider,
      'videos_refused',
      (token) => provider.channelVideos!(integration.internalId, token, days)
    );

    await ioRedis.set(
      key,
      JSON.stringify(videos),
      'EX',
      !process.env.NODE_ENV || process.env.NODE_ENV === 'development' ? 1 : 3600
    );
    return videos;
  }

  // What a platform tells about the viewers of a channel. It is days late with
  // it, so it is kept for half a day.
  private async aboutViewers<T>(
    orgId: string,
    {
      integration,
      provider,
    }: { integration: Integration; provider: SocialProvider },
    name: string,
    call: (token: string) => Promise<T>
  ): Promise<T> {
    const key = `integration:${orgId}:${integration.id}:${name}:${VIEWERS_DAYS}`;
    const cached = await ioRedis.get(key);
    if (cached) {
      return JSON.parse(cached);
    }

    const rows = await this.callChannel(
      integration,
      provider,
      `${name}_refused`,
      call
    );
    await ioRedis.set(
      key,
      JSON.stringify(rows),
      'EX',
      !process.env.NODE_ENV || process.env.NODE_ENV === 'development'
        ? 1
        : 12 * 60 * 60
    );
    return rows;
  }

  // What led the viewers to the videos of a channel, and what they searched for
  async viewerSources(orgId: string, id: string) {
    const channel = await this.channelWith(orgId, id, 'viewerSources', {
      code: 'unsupported_provider',
      message: 'do not tell how their viewers found them',
    });
    const { integration, provider } = channel;

    const rows = await this.aboutViewers(orgId, channel, 'sources', (token) =>
      provider.viewerSources!(integration.internalId, token, VIEWERS_DAYS)
    );
    // null when they cannot be read now, the sources are good without them
    const searches = provider.viewerSearches
      ? await this.aboutViewers(orgId, channel, 'searches', (token) =>
          provider.viewerSearches!(integration.internalId, token, VIEWERS_DAYS)
        ).catch((err) => {
          console.error(`Could not read the searches of ${id}:`, err?.message);
          return null;
        })
      : [];
    const views = sumBy(rows, 'views');

    return {
      days: VIEWERS_DAYS,
      sources: rows
        .filter((row) => row.views > 0)
        .map((row) => ({ ...row, share: row.views / views })),
      searches,
    };
  }

  // Where the viewers of a channel were and the languages spoken most there
  async viewerCountries(orgId: string, id: string) {
    const channel = await this.channelWith(orgId, id, 'viewerCountries', {
      code: 'unsupported_provider',
      message: 'do not tell where their viewers are',
    });
    const { integration, provider } = channel;

    const rows = await this.aboutViewers(orgId, channel, 'countries', (token) =>
      provider.viewerCountries!(integration.internalId, token, VIEWERS_DAYS)
    );
    const views = sumBy(rows, 'views');
    const countries = rows
      .filter((row) => row.views > 0)
      .map((row) => ({ ...row, share: row.views / views }));
    // tr and tr_TR are the same language
    const own = provider.captionsLanguage?.toLowerCase().split(/[-_]/)[0];

    return {
      days: VIEWERS_DAYS,
      countries,
      languages: orderBy(
        Object.entries(
          groupBy(
            countries,
            ({ country }) =>
              new Intl.Locale(`und-${country}`).maximize().language
          )
        ).map(([language, list]) => ({
          language,
          countries: list.map(({ country }) => country),
          share: sumBy(list, 'share'),
          own: language === own,
        })),
        'share',
        'desc'
      ).filter(({ share, own }) => own || share >= LANGUAGE_MIN_SHARE),
    };
  }

  // The newest comments under the posts of all channels, or of one. They stay
  // on the platforms, only a short copy is kept; a channel that cannot be read
  // is named with the reason and does not hold up the others.
  async comments(orgId: string, id?: string) {
    const integrations = (await this.getIntegrationsList(orgId)).filter(
      (p) =>
        (!id || p.id === id) &&
        !p.disabled &&
        this._integrationManager.getSocialIntegration(p.providerIdentifier)
          ?.channelComments
    );
    // an empty list would look like a channel without comments
    if (id && !integrations.length) {
      throw new HttpException(
        { code: 'channel_not_found', message: 'Channel not found' },
        404
      );
    }
    const lists = await Promise.all(
      integrations.map((p) =>
        this.inTime(this.channelComments(orgId, p.id)).then(
          (comments) => ({ comments, error: undefined }),
          (err) => {
            if (err instanceof HttpException) {
              return { comments: [], error: err.getResponse() };
            }
            console.error(
              `Could not read the comments of ${p.id}:`,
              err?.message
            );
            return { comments: [], error: { code: 'comments_failed' } };
          }
        )
      )
    );

    return {
      channels: integrations.map((p, index) => {
        const provider = this._integrationManager.getSocialIntegration(
          p.providerIdentifier
        );
        return {
          id: p.id,
          name: p.customName || p.name,
          picture: p.picture,
          identifier: p.providerIdentifier,
          replyMaxLength: provider.replyMaxLength,
          canHide: !!provider.hideComment,
          error: lists[index].error as
            | { code: string; message?: string }
            | undefined,
        };
      }),
      comments: orderBy(
        lists.flatMap(({ comments }, index) =>
          comments.map((comment) => ({
            ...comment,
            channel: integrations[index].id,
            // the channel had the last word
            answered: (
              last(comment.replies.filter((p: ChannelReply) => !p.hidden)) ||
              comment
            ).own,
          }))
        ),
        'createdAt',
        'desc'
      ),
    };
  }

  // The proxy in front of the server gives up after a minute. What comes later
  // is kept for the next look.
  async inTime<T>(
    read: Promise<T>,
    seconds = 40,
    late = new Error('The platform is too slow')
  ) {
    let timeout: NodeJS.Timeout;
    try {
      return await Promise.race([
        read,
        new Promise<never>((_, reject) => {
          timeout = setTimeout(() => reject(late), seconds * 1000);
        }),
      ]);
    } finally {
      clearTimeout(timeout!);
    }
  }

  private async channelComments(
    orgId: string,
    id: string
  ): Promise<ChannelComment[]> {
    const { integration, provider } = await this.channelWith(
      orgId,
      id,
      'channelComments',
      { code: 'unsupported_provider', message: 'do not list their comments' }
    );

    const key = `integration:${orgId}:${id}:comments`;
    const cached = await ioRedis.get(key);
    if (cached) {
      return JSON.parse(cached);
    }

    const comments = await this.callChannel(
      integration,
      provider,
      'comments_refused',
      (token) =>
        provider.channelComments!(integration.internalId, token, integration)
    );
    await ioRedis.set(key, JSON.stringify(comments), 'EX', 300);
    return comments;
  }

  async replyToComment(
    orgId: string,
    id: string,
    commentId: string,
    message: string,
    seen: string[] = []
  ): Promise<ChannelReply> {
    const { integration, provider } = await this.channelWith(
      orgId,
      id,
      'replyToComment',
      { code: 'unsupported_provider', message: 'do not answer comments' }
    );
    const key = `integration:${orgId}:${id}:comments`;
    const repliedKey = `integration:${orgId}:${id}:replied:${commentId}`;

    const sendingKey = `${repliedKey}:sending`;
    // the list a person looks at does not show what the others do
    const answered = (replyId?: string) =>
      new HttpException(
        {
          code: 'already_answered',
          message: 'Somebody answered this comment in the meantime',
          replyId,
        },
        409
      );

    if (!(await ioRedis.set(sendingKey, '1', 'EX', 2 * 60, 'NX'))) {
      throw answered();
    }
    try {
      const replied = await ioRedis.get(repliedKey);
      if (replied && !seen.includes(replied)) {
        throw answered(replied);
      }

      const { id: replyId } = await this.callChannel(
        integration,
        provider,
        'reply_refused',
        (token) => provider.replyToComment!(token, commentId, message)
      );
      const reply = {
        id: replyId,
        text: message,
        author: integration.name,
        createdAt: new Date().toISOString(),
        own: true,
      };
      await this.keepReply(key, repliedKey, commentId, reply);
      return reply;
    } catch (err) {
      if (!(err instanceof UnknownOutcome)) {
        throw err;
      }
      // the next look at the list shows whether it is there, until then only
      // the person who is told about it can send again
      const replyId = `unknown-${Date.now()}`;
      await Promise.all([
        ioRedis.del(key),
        ioRedis.set(repliedKey, replyId, 'EX', 24 * 60 * 60),
      ]).catch(() => undefined);
      throw new HttpException(
        { code: 'reply_unknown', message: err.message, replyId },
        503
      );
    } finally {
      await ioRedis.del(sendingKey).catch(() => undefined);
    }
  }

  // The platform can be late with a reply: without it in the list somebody
  // would answer a second time
  private async keepReply(
    key: string,
    repliedKey: string,
    commentId: string,
    reply: ChannelReply
  ) {
    try {
      await ioRedis.set(repliedKey, reply.id, 'EX', 24 * 60 * 60);
      await this.changeKept(key, (comments) => {
        const comment = comments.find((p) => p.id === commentId);
        comment?.replies.push(reply);
        return !!comment;
      });
    } catch (err) {
      console.error(
        `Could not keep the reply to ${commentId}:`,
        (err as Error)?.message
      );
    }
  }

  // Changes the kept list of the comments, unless `change` found nothing in it
  private async changeKept(
    key: string,
    change: (comments: ChannelComment[]) => boolean
  ) {
    const cached: ChannelComment[] = JSON.parse(
      (await ioRedis.get(key)) || '[]'
    );
    if (change(cached)) {
      await ioRedis.set(key, JSON.stringify(cached), 'KEEPTTL', 'XX');
    }
  }

  // Takes a comment of a viewer, or a reply, out of the public view of the
  // platform or back into it
  async hideComment(
    orgId: string,
    id: string,
    commentId: string,
    hidden: boolean
  ) {
    const { integration, provider } = await this.channelWith(
      orgId,
      id,
      'hideComment',
      { code: 'unsupported_provider', message: 'do not hide comments' }
    );
    const key = `integration:${orgId}:${id}:comments`;
    try {
      await this.callChannel(integration, provider, 'hide_refused', (token) =>
        provider.hideComment!(token, commentId, hidden)
      );
    } catch (err) {
      if (!(err instanceof UnknownOutcome)) {
        throw err;
      }
      // the next look at the list shows whether it is hidden
      await ioRedis.del(key).catch(() => undefined);
      throw new HttpException(
        { code: 'hide_unknown', message: err.message },
        503
      );
    }
    await this.changeKept(key, (comments) => {
      const comment = comments
        .flatMap((p): ChannelReply[] => [p, ...p.replies])
        .find((p) => p.id === commentId);
      if (comment) {
        comment.hidden = hidden;
      }
      return !!comment;
    }).catch((err) =>
      console.error(`Could not keep that ${commentId} changed:`, err?.message)
    );
    return { hidden };
  }

  // A short text to the chat of a channel, for its own people. After an
  // UnknownOutcome the platform may have it, after any other error it has not
  async sendNotification(orgId: string, id: string, text: string) {
    const { integration, provider } = await this.channelWith(
      orgId,
      id,
      'sendNotification',
      { code: 'unsupported_provider', message: 'take no notifications' }
    );
    await this.callChannel(
      integration,
      provider,
      'notification_refused',
      (token) => provider.sendNotification!(token, text)
    );
  }

  // Asks the platform something about a video of the channel in more languages
  private async ofVideo<T>(
    orgId: string,
    id: string,
    method: keyof SocialProvider,
    call: (provider: SocialProvider, token: string) => Promise<T>
  ) {
    const { integration, provider } = await this.channelWith(
      orgId,
      id,
      method,
      {
        code: 'languages_not_supported',
        message: 'take no texts in other languages',
      }
    );
    return this.callChannel(
      integration,
      provider,
      'languages_refused',
      (token) => call(provider, token)
    );
  }

  videoTexts(orgId: string, id: string, videoId: string) {
    return this.ofVideo(orgId, id, 'videoTexts', (provider, token) =>
      provider.videoTexts!(token, videoId)
    );
  }

  videoCaptions(orgId: string, id: string, videoId: string, language: string) {
    return this.ofVideo(orgId, id, 'videoCaptions', (provider, token) =>
      provider.videoCaptions!(token, videoId, language)
    );
  }

  addVideoLanguage(
    orgId: string,
    id: string,
    videoId: string,
    from: string,
    texts: { language: string; title: string; description: string }
  ) {
    return this.ofVideo(orgId, id, 'addVideoLanguage', (provider, token) =>
      provider.addVideoLanguage!(token, videoId, from, texts)
    );
  }

  async changeVideoCover(
    orgId: string,
    id: string,
    videoId: string,
    cover: string
  ) {
    const { integration, provider } = await this.channelWith(
      orgId,
      id,
      'changeVideoCover',
      {
        code: 'unsupported_provider',
        message: 'do not change the cover of a published video',
      }
    );
    try {
      await this.callChannel(integration, provider, 'cover_refused', (token) =>
        provider.changeVideoCover!(token, videoId, cover)
      );
    } catch (err) {
      if (!(err instanceof UnknownOutcome)) {
        throw err;
      }
      throw new HttpException(
        {
          code: 'cover_unknown',
          message:
            'The platform did not say whether it took the cover, send it again',
        },
        503
      );
    }
    return { changed: true };
  }

  // Why the channel cannot publish, undefined when it can or when the platform
  // did not say. It only looks: a refresh that fails would mark the channel.
  async channelProblem(orgId: string, id: string) {
    const integration =
      await this._integrationRepository.getActiveIntegrationById(id, orgId);
    if (!integration) {
      return 'the channel is no longer connected';
    }
    if (integration.disabled) {
      return 'the channel is disabled';
    }
    if (integration.refreshNeeded || integration.inBetweenSteps) {
      return 'the channel has to be reconnected';
    }

    try {
      await this._integrationManager
        .getSocialIntegration(integration.providerIdentifier)
        ?.checkChannel?.(integration.token, integration);
    } catch (err) {
      if (err instanceof RefreshToken || err instanceof Disconnect) {
        return 'the platform no longer accepts the channel, it has to be reconnected';
      }
    }
    return undefined;
  }

  private refuseUnavailableChannel(integration: Integration) {
    if (
      integration.disabled ||
      integration.refreshNeeded ||
      integration.inBetweenSteps
    ) {
      throw new HttpException(
        {
          code: 'channel_unavailable',
          message:
            'The channel is disabled or has to be reconnected in Postiz first',
        },
        400
      );
    }
  }

  // The stored token, or a new one when it expired or the platform refused it.
  // Quiet: a refresh that fails here, for a network error too, says nothing
  // about the posts of the channel.
  private async channelToken(
    integration: Integration,
    provider: SocialProvider,
    force = false
  ) {
    if (
      !force &&
      (!dayjs(integration.tokenExpiration).isBefore(dayjs()) ||
        provider.noRefreshBeforeCall)
    ) {
      return integration.token;
    }

    const refresh = await this._refreshIntegrationService.refresh(
      integration,
      '',
      true
    );
    if (!refresh) {
      throw new HttpException(
        {
          code: 'channel_unavailable',
          message:
            'The channel token could not be refreshed, reconnect the channel in Postiz',
        },
        400
      );
    }

    if (provider.refreshWait) {
      await timer(10000);
    }
    return refresh.accessToken;
  }

  async refreshToken(provider: SocialProvider, refresh: string) {
    try {
      const { refreshToken, accessToken, expiresIn } =
        await provider.refreshToken(refresh);

      if (!refreshToken || !accessToken || !expiresIn) {
        return false;
      }

      return { refreshToken, accessToken, expiresIn };
    } catch (e) {
      return false;
    }
  }

  async disconnectChannel(orgId: string, integration: Integration, err = '') {
    await this._integrationRepository.disconnectChannel(orgId, integration.id);
    await this.informAboutRefreshError(orgId, integration, err);
  }

  // A reconnect that came back from a different provider (MIGRATE_PROVIDERS):
  // match the disconnected channel by profile and move it to the new provider
  // in place, so scheduled posts, settings and customers survive. Throws the
  // same error as a mismatched reconnect when the migration is not configured
  // or the user connected a different account.
  async migrateIntegration(
    org: string,
    oldInternalId: string,
    newProvider: string,
    auth: { id: string; username: string }
  ) {
    const existing = await this._integrationRepository.getIntegrationByInternalId(
      org,
      oldInternalId
    );

    if (!existing) {
      throw new NotEnoughScopes(
        'Please refresh the channel that needs to be refreshed'
      );
    }

    if (
      this._integrationManager.getMigrationTarget(
        existing.providerIdentifier
      ) !== newProvider
    ) {
      throw new NotEnoughScopes(
        `Please connect the same account (@${existing.profile}) that needs to be refreshed`
      );
    }

    const oldProvider = this._integrationManager.getSocialIntegration(
      existing.providerIdentifier
    );

    if (!oldProvider.migrationMatch(auth, existing)) {
      throw new NotEnoughScopes(
        `Please connect the same account (@${existing.profile}) that needs to be refreshed`
      );
    }

    if (
      await this._integrationRepository.getIntegrationByInternalId(org, auth.id)
    ) {
      throw new NotEnoughScopes(
        'This account is already connected as another channel, please delete one of them first'
      );
    }

    return this._integrationRepository.migrateIntegration(
      org,
      existing.id,
      auth.id,
      newProvider,
      existing.rootInternalId === existing.internalId
        ? auth.id
        : existing.rootInternalId
    );
  }

  // A fresh connect of a migration target (MIGRATE_PROVIDERS) for an account
  // the org already has on the source provider: adopt that channel instead of
  // creating a confusing duplicate - the channel is migrated in place exactly
  // like a reconnect, and the follow-up upsert stores the fresh tokens. A no-op
  // when nothing matches, so a genuinely new account still creates a channel.
  async migrateIntegrationOnConnect(
    org: string,
    newProvider: string,
    auth: { id: string; username: string }
  ) {
    const sources = this._integrationManager.getMigrationSources(newProvider);
    if (
      !sources.length ||
      this._integrationManager.getSocialIntegration(newProvider).isBetweenSteps
    ) {
      return;
    }

    // the account already exists on the new provider: the normal upsert
    // updates it, nothing to adopt
    if (
      await this._integrationRepository.getIntegrationByInternalId(org, auth.id)
    ) {
      return;
    }

    const existing = (
      await this._integrationRepository.getIntegrationsList(org)
    ).find(
      (p) =>
        sources.includes(p.providerIdentifier) &&
        this._integrationManager
          .getSocialIntegration(p.providerIdentifier)
          .migrationMatch(auth, p)
    );

    if (!existing) {
      return;
    }

    return this._integrationRepository.migrateIntegration(
      org,
      existing.id,
      auth.id,
      newProvider,
      existing.rootInternalId === existing.internalId
        ? auth.id
        : existing.rootInternalId
    );
  }

  async informAboutRefreshError(
    orgId: string,
    integration: Integration,
    err = ''
  ) {
    await this._notificationService.inAppNotification(
      orgId,
      `Could not refresh your ${integration.providerIdentifier} channel`,
      `Could not refresh your ${integration.providerIdentifier} channel ${err}. Please go back to the system and connect it again ${process.env.FRONTEND_URL}/launches`,
      true,
      false,
      'info'
    );
  }

  async refreshNeeded(org: string, id: string) {
    return this._integrationRepository.refreshNeeded(org, id);
  }

  async setBetweenRefreshSteps(id: string) {
    return this._integrationRepository.setBetweenRefreshSteps(id);
  }

  async refreshTokens() {
    const integrations = await this._integrationRepository.needsToBeRefreshed();
    for (const integration of integrations) {
      const provider = this._integrationManager.getSocialIntegration(
        integration.providerIdentifier
      );

      const data = await this.refreshToken(provider, integration.refreshToken!);

      if (!data) {
        const flagged = await this._integrationRepository.refreshNeeded(
          integration.organizationId,
          integration.id
        );
        if (flagged) {
          await this.informAboutRefreshError(
            integration.organizationId,
            integration
          );
        }
        continue;
      }

      const { refreshToken, accessToken, expiresIn } = data;

      await this.createOrUpdateIntegration(
        undefined,
        // a root that is a page id (older channels) names no login: other
        // organizations' channels of that page can belong to other logins
        !!provider.oneTimeToken &&
          !provider.isPageId?.(integration.rootInternalId || ''),
        integration.organizationId,
        integration.name,
        undefined,
        'social',
        integration.internalId,
        integration.providerIdentifier,
        accessToken,
        refreshToken,
        expiresIn,
        undefined,
        false,
        undefined,
        undefined,
        undefined,
        undefined,
        // stored only if no reconnect moved the channel meanwhile
        integration.rootInternalId
      );
    }
  }

  async disableChannel(org: string, id: string) {
    return this._integrationRepository.disableChannel(org, id);
  }

  async enableChannel(org: string, totalChannels: number, id: string) {
    const integrations = (
      await this._integrationRepository.getIntegrationsList(org)
    ).filter((f) => !f.disabled);
    if (
      !!process.env.STRIPE_PUBLISHABLE_KEY &&
      integrations.length >= totalChannels
    ) {
      throw new Error('You have reached the maximum number of channels');
    }

    return this._integrationRepository.enableChannel(org, id);
  }

  async getPostsForChannel(org: string, id: string) {
    return this._integrationRepository.getPostsForChannel(org, id);
  }

  async deleteChannel(org: string, id: string) {
    return this._integrationRepository.deleteChannel(org, id);
  }

  async disableIntegrations(org: string, totalChannels: number) {
    return this._integrationRepository.disableIntegrations(org, totalChannels);
  }

  async enableAllIntegrations(org: string) {
    return this._integrationRepository.enableAllIntegrations(org);
  }

  async checkForDeletedOnceAndUpdate(org: string, page: string) {
    return this._integrationRepository.checkForDeletedOnceAndUpdate(org, page);
  }

  async saveProviderPage(org: string, id: string, data: any) {
    const getIntegration = await this._integrationRepository.getIntegrationById(
      org,
      id
    );
    if (!getIntegration) {
      throw new HttpException('Integration not found', HttpStatus.NOT_FOUND);
    }
    const provider = this._integrationManager.getSocialIntegration(
      getIntegration.providerIdentifier
    );

    if (
      !getIntegration.inBetweenSteps &&
      !this.needsPageSelection(getIntegration, provider)
    ) {
      throw new HttpException('Invalid request', HttpStatus.BAD_REQUEST);
    }

    if (!provider.fetchPageInformation) {
      throw new HttpException(
        'Provider does not support page selection',
        HttpStatus.BAD_REQUEST
      );
    }

    const getIntegrationInformation = await provider.fetchPageInformation(
      getIntegration.token,
      data
    );

    // a page the login cannot read comes back without an id
    if (!getIntegrationInformation?.id) {
      throw new HttpException(
        'This page could not be loaded, please try again',
        HttpStatus.BAD_REQUEST
      );
    }

    await this.checkForDeletedOnceAndUpdate(
      org,
      String(getIntegrationInformation.id)
    );

    // The account is already a channel of another provider (the other login
    // of the same platform): updateIntegration only takes over a channel of
    // the same provider, the save would fail on the unique account id
    const connected =
      await this._integrationRepository.getIntegrationByInternalId(
        org,
        String(getIntegrationInformation.id)
      );
    if (
      connected &&
      connected.id !== id &&
      connected.providerIdentifier !== getIntegration.providerIdentifier
    ) {
      throw new HttpException(
        'This account is already connected as another channel, please delete one of them first',
        HttpStatus.BAD_REQUEST
      );
    }

    const saved = await this._integrationRepository.updateIntegration(
      id,
      {
        picture: getIntegrationInformation.picture,
        internalId: String(getIntegrationInformation.id),
        organizationId: org,
        name: getIntegrationInformation.name,
        inBetweenSteps: false,
        token: getIntegrationInformation.access_token,
        profile: getIntegrationInformation.username,
      },
      getIntegration
    );

    if (!saved) {
      throw new HttpException('Invalid request', HttpStatus.BAD_REQUEST);
    }

    return { success: true };
  }

  // Several pages of one login (multiAdd providers). The login's row takes
  // the first page that is not a channel yet and is saved last; every other
  // page gets a copy of it, made and saved one by one while it still holds
  // the login's token. A page that is already a channel of the workspace is a
  // reconnect: its save updates that channel and drops the copy, so it needs
  // no free slot. A page that fails leaves the others saved.
  async saveProviderPages(
    org: string,
    id: string,
    allPages: any[],
    canAddChannel: () => Promise<boolean>
  ) {
    if (allPages.length > 100) {
      throw new HttpException('Too many pages selected', HttpStatus.BAD_REQUEST);
    }
    const pages = allPages.filter(
      (page, index) =>
        allPages.findIndex((p) => JSON.stringify(p) === JSON.stringify(page)) ===
        index
    );
    if (!pages.length) {
      throw new HttpException('Invalid request', HttpStatus.BAD_REQUEST);
    }

    const getIntegration = await this._integrationRepository.getIntegrationById(
      org,
      id
    );
    if (!getIntegration) {
      throw new HttpException('Integration not found', HttpStatus.NOT_FOUND);
    }
    const provider = this._integrationManager.getSocialIntegration(
      getIntegration.providerIdentifier
    );
    if (
      !provider.multiAdd ||
      !provider.fetchPageInformation ||
      !this.needsPageSelection(getIntegration, provider)
    ) {
      throw new HttpException('Invalid request', HttpStatus.BAD_REQUEST);
    }

    // one page at a time, the provider rate-limits the login's token
    const connected: boolean[] = [];
    const loaded: boolean[] = [];
    for (const page of pages) {
      try {
        const information = await provider.fetchPageInformation(
          getIntegration.token,
          page
        );
        const existing = information?.id
          ? await this._integrationRepository.getIntegrationByInternalId(
              org,
              String(information.id)
            )
          : null;
        // a disconnected channel holds no slot, reviving it needs one
        const isConnected = !!existing && !existing.refreshNeeded;
        loaded.push(!!information?.id);
        connected.push(isConnected);
      } catch (err) {
        loaded.push(false);
        connected.push(false);
      }
    }

    const firstNew = loaded.findIndex((ok, i) => ok && !connected[i]);
    const own =
      firstNew > -1 ? firstNew : Math.max(0, loaded.indexOf(true));
    const failed: { index: number; error: string }[] = [];
    const fail = (index: number, err: any) =>
      failed.push({
        index,
        error: err instanceof HttpException ? err.message : 'Could not add page',
      });

    for (let i = 0; i < pages.length; i++) {
      if (i === own) {
        continue;
      }
      let copy: { id: string } | null = null;
      try {
        if (!connected[i] && !(await canAddChannel())) {
          failed.push({
            index: i,
            error: 'The channel limit of your plan was reached',
          });
          continue;
        }
        copy = await this._integrationRepository.copyInBetweenIntegration(
          org,
          id
        );
        if (!copy) {
          fail(i, null);
          continue;
        }
        await this.saveProviderPage(org, copy.id, pages[i]);
      } catch (err) {
        if (copy) {
          await this._integrationRepository
            .removeInBetweenIntegration(org, copy.id)
            .catch(() => null);
        }
        fail(i, err);
      }
    }

    try {
      await this.saveProviderPage(org, id, pages[own]);
    } catch (err) {
      fail(own, err);
    }

    return { success: !failed.length, failed };
  }

  // Connect links (public API): the link opens a Postiz page that explains what
  // connecting the channel means, and only from there the person is sent to
  // the platform. Like the invite links of the dashboard, only providers that
  // connect with a plain redirect can be linked.
  async createConnectLink(
    org: string,
    integration: string,
    redirectUrl?: string,
    allowMultiple?: boolean
  ) {
    if (
      !this._integrationManager
        .getAllowedSocialsIntegrations()
        .includes(integration) ||
      this._integrationManager.isHiddenProvider(integration)
    ) {
      throw new HttpException('Integration not allowed', HttpStatus.BAD_REQUEST);
    }

    if (
      !this._integrationManager
        .getLinkableSocialsIntegrations()
        .includes(integration)
    ) {
      throw new HttpException(
        'This integration cannot be connected with a link',
        HttpStatus.BAD_REQUEST
      );
    }

    const token = randomBytes(32).toString('hex');
    await ioRedis.set(
      `connectLink:${token}`,
      JSON.stringify({
        org,
        integration,
        redirectUrl,
        allowMultiple: !!allowMultiple,
        redirectTo: redirectUrl
          ? this.connectLinkRedirectHost(redirectUrl)
          : undefined,
      }),
      'EX',
      3600
    );

    return { url: `${process.env.FRONTEND_URL}/integrations/connect/${token}` };
  }

  // The browser is sent to this URL with the result added to its query string,
  // and the page shows its host: it has to be http(s), parse the way a browser
  // reads it and carry no fragment
  private connectLinkRedirectHost(redirectUrl: string) {
    try {
      const { protocol, host } = new URL(redirectUrl);
      if (
        ['http:', 'https:'].includes(protocol) &&
        !redirectUrl.includes('#')
      ) {
        return host;
      }
    } catch (err) {}

    throw new HttpException(
      'The redirect URL must be an http(s) URL without a fragment',
      HttpStatus.BAD_REQUEST
    );
  }

  private async loadConnectLink(token: string) {
    const link = JSON.parse(
      (await ioRedis.get(`connectLink:${token}`)) || 'null'
    ) as {
      org: string;
      integration: string;
      redirectUrl?: string;
      allowMultiple?: boolean;
      redirectTo?: string;
    } | null;
    if (!link) {
      throw new HttpException(
        'This connection link expired, please ask for a new one',
        HttpStatus.NOT_FOUND
      );
    }
    return link;
  }

  // The organization the channel is added to, the controller checks its plan
  async getConnectLinkOrganization(token: string) {
    return (await this.loadConnectLink(token)).org;
  }

  // What the page shows: the platform, and where the person ends up afterwards
  async getConnectLink(token: string) {
    const { integration, redirectTo } = await this.loadConnectLink(token);
    const provider = this._integrationManager.getSocialIntegration(integration);
    return {
      identifier: provider.identifier,
      name: provider.name,
      ...(redirectTo ? { redirectTo } : {}),
    };
  }

  // The person agreed: from here it is the same flow as connecting from the
  // dashboard, the platform sends them back to /integrations/social/:provider.
  // The link stays valid until it expires, so they can come back and try again
  async startConnectLink(token: string, browser: string) {
    const { org, integration, redirectUrl, allowMultiple } =
      await this.loadConnectLink(token);
    const provider = this._integrationManager.getSocialIntegration(integration);

    try {
      const { codeVerifier, state, url } = await provider.generateAuthUrl();

      await ioRedis.set(`organization:${state}`, org, 'EX', 3600);
      await ioRedis.set(`login:${state}`, codeVerifier, 'EX', 3600);
      await ioRedis.set(`browser:${state}`, browser, 'EX', 3600);
      await ioRedis.set(`provider:${state}`, provider.identifier, 'EX', 3600);
      if (redirectUrl) {
        await ioRedis.set(`redirect:${state}`, redirectUrl, 'EX', 3600);
      }
      if (!allowMultiple) {
        await ioRedis.set(`singlePage:${state}`, '1', 'EX', 3600);
      }

      return { url };
    } catch (err) {
      throw new HttpException(
        'Failed to generate auth URL',
        HttpStatus.INTERNAL_SERVER_ERROR
      );
    }
  }

  async checkAnalytics(
    org: Organization,
    integration: string,
    date: string,
    forceRefresh = false
  ): Promise<AnalyticsData[]> {
    // Days to load, missing or invalid on some public API calls (same default as the app)
    const days = Number(date) > 0 ? Number(date) : 7;
    const getIntegration = await this.getIntegrationById(org.id, integration);

    if (!getIntegration) {
      throw new Error('Invalid integration');
    }

    if (getIntegration.type !== 'social') {
      return [];
    }

    const integrationProvider = this._integrationManager.getSocialIntegration(
      getIntegration.providerIdentifier
    );

    // A deleted channel is neither refreshed nor called
    if (getIntegration.deletedAt) {
      return [];
    }

    if (
      (dayjs(getIntegration?.tokenExpiration).isBefore(dayjs()) &&
        !integrationProvider.noRefreshBeforeCall) ||
      forceRefresh
    ) {
      const data = await this._refreshIntegrationService.refresh(
        getIntegration
      );
      if (!data) {
        return [];
      }

      const { accessToken } = data;

      if (accessToken) {
        getIntegration.token = accessToken;

        if (integrationProvider.refreshWait) {
          await timer(10000);
        }
      } else {
        await this.disconnectChannel(org.id, getIntegration);
        return [];
      }
    }

    const getIntegrationData = await ioRedis.get(
      `integration:${org.id}:${integration}:${days}`
    );
    if (getIntegrationData) {
      return JSON.parse(getIntegrationData);
    }

    if (integrationProvider.analytics) {
      try {
        const loadAnalytics = await integrationProvider.analytics(
          getIntegration.internalId,
          getIntegration.token,
          days
        );

        // The same window one period earlier, for the comparison, when the
        // provider can load it, for the ranges the app offers and only when
        // there is something to compare. Otherwise no comparison.
        const previousAnalytics =
          integrationProvider.analyticsPreviousPeriod &&
          loadAnalytics?.length &&
          integrationProvider.analyticsDays?.().includes(days)
            ? await integrationProvider
                .analytics(
                  getIntegration.internalId,
                  getIntegration.token,
                  days,
                  days
                )
                .catch((): AnalyticsData[] => [])
            : [];

        const analytics = this.withPeriodTotals(
          loadAnalytics,
          previousAnalytics,
          days
        );

        await ioRedis.set(
          `integration:${org.id}:${integration}:${days}`,
          JSON.stringify(analytics),
          'EX',
          !process.env.NODE_ENV || process.env.NODE_ENV === 'development'
            ? 1
            : 3600
        );
        return analytics;
      } catch (e) {
        if (e instanceof RefreshToken) {
          return this.checkAnalytics(org, integration, date, true);
        }
      }
    }

    return [];
  }

  // Each metric's value for the whole period (the sum of its points, their
  // average or the latest one, as the provider says), and the same value one
  // period earlier when it was loaded
  withPeriodTotals(
    analytics: AnalyticsData[],
    previous: AnalyticsData[] = [],
    days = 0
  ): AnalyticsData[] {
    return (analytics || []).map((metric) => {
      const total = this.periodTotal(metric);
      const earlier = previous.find((p) => p.label === metric.label);

      // Platforms that report days late (YouTube, LinkedIn followers) return
      // fewer days for the current period: compare the same number of days
      // from the start of each period, not a full period with a partial one
      const comparable =
        earlier &&
        metric.data?.length > 1 &&
        earlier.data?.length > metric.data.length
          ? { ...earlier, data: earlier.data.slice(0, metric.data.length) }
          : earlier;

      const before = days ? this.periodTotal(comparable) : undefined;

      return {
        ...metric,
        ...(total !== undefined ? { total } : {}),
        ...(before !== undefined
          ? {
              previous: {
                total: before,
                from: dayjs()
                  .subtract(days * 2, 'day')
                  .format('YYYY-MM-DD'),
                to: dayjs().subtract(days, 'day').format('YYYY-MM-DD'),
              },
            }
          : {}),
      };
    });
  }

  private periodTotal(metric?: AnalyticsData): string | undefined {
    const values = (metric?.data || [])
      .map((point) => Number(point.total))
      .filter((point) => Number.isFinite(point));

    if (!metric || !values.length) {
      return undefined;
    }

    if (metric.aggregation === 'latest') {
      return String(values[values.length - 1]);
    }

    const sum = values.reduce((all, point) => all + point, 0);
    if (metric.average || metric.aggregation === 'average') {
      return String(Math.round((sum / values.length) * 100) / 100);
    }

    return String(sum);
  }

  customers(orgId: string) {
    return this._integrationRepository.customers(orgId);
  }

  async updateCustomerName(orgId: string, id: string, name: string) {
    const exists = await this._integrationRepository.getCustomerByName(
      orgId,
      name
    );
    if (exists && exists.id !== id) {
      throw new HttpException(
        'A group with this name already exists',
        HttpStatus.BAD_REQUEST
      );
    }
    return this._integrationRepository.updateCustomerName(orgId, id, name);
  }

  getOrganizationPlugs(org: string) {
    return this._integrationRepository.getOrganizationPlugs(org);
  }

  getPlugsByIntegrationId(org: string, integrationId: string) {
    return this._integrationRepository.getPlugsByIntegrationId(
      org,
      integrationId
    );
  }

  async processInternalPlug(
    data: {
      post: string;
      originalIntegration: string;
      integration: string;
      plugName: string;
      orgId: string;
      delay: number;
      information: any;
    },
    forceRefresh = false
  ): Promise<any> {
    const originalIntegration =
      await this._integrationRepository.getIntegrationById(
        data.orgId,
        data.originalIntegration
      );

    const getIntegration = await this._integrationRepository.getIntegrationById(
      data.orgId,
      data.integration
    );

    if (!getIntegration || !originalIntegration) {
      return;
    }

    // the plug comes from the settings of the post: it has to be one of the
    // platform the post was published on
    if (
      !this._integrationManager
        .getInternalPlugs(originalIntegration.providerIdentifier)
        .internalPlugs.some((p: any) => p.identifier === data.plugName)
    ) {
      return;
    }

    const getAllInternalPlugs = this._integrationManager
      .getInternalPlugs(getIntegration.providerIdentifier)
      .internalPlugs.find((p: any) => p.identifier === data.plugName);

    if (!getAllInternalPlugs) {
      return;
    }

    const getSocialIntegration = this._integrationManager.getSocialIntegration(
      getIntegration.providerIdentifier
    );

    // @ts-ignore
    await getSocialIntegration?.[getAllInternalPlugs.methodName]?.(
      getIntegration,
      originalIntegration,
      data.post,
      data.information
    );

    return;
  }

  async processPlugs(data: {
    plugId: string;
    postId: string;
    delay: number;
    totalRuns: number;
    currentRun: number;
  }) {
    const getPlugById = await this._integrationRepository.getPlug(data.plugId);
    if (!getPlugById) {
      return true;
    }

    const integration = this._integrationManager.getSocialIntegration(
      getPlugById.integration.providerIdentifier
    );

    // @ts-ignore
    const process = await integration[getPlugById.plugFunction](
      getPlugById.integration,
      data.postId,
      JSON.parse(getPlugById.data).reduce((all: any, current: any) => {
        all[current.name] = current.value;
        return all;
      }, {})
    );

    if (process) {
      return true;
    }

    if (data.totalRuns === data.currentRun) {
      return true;
    }

    return false;
  }

  async createOrUpdatePlug(
    orgId: string,
    integrationId: string,
    body: PlugDto
  ) {
    const { activated } = await this._integrationRepository.createOrUpdatePlug(
      orgId,
      integrationId,
      body
    );

    return {
      activated,
    };
  }

  async changePlugActivation(orgId: string, plugId: string, status: boolean) {
    const { id, integrationId, plugFunction } =
      await this._integrationRepository.changePlugActivation(
        orgId,
        plugId,
        status
      );

    return { id };
  }

  async getPlugs(orgId: string, integrationId: string) {
    return this._integrationRepository.getPlugs(orgId, integrationId);
  }

  async loadExisingData(
    methodName: string,
    integrationId: string,
    id: string[]
  ) {
    const exisingData = await this._integrationRepository.loadExisingData(
      methodName,
      integrationId,
      id
    );
    const loadOnlyIds = exisingData.map((p) => p.value);
    return difference(id, loadOnlyIds);
  }

  // The tokens of a channel that came from a workflow. A workflow carries the
  // channel from one activity to the next, so an activity can get its tokens
  // encrypted (an activity handed them out that way) or plain (the workflow
  // started before the tokens were encrypted, or the install has no
  // encryption), and even one of each. Every activity that uses a token of a
  // channel it got from a workflow goes through here first; a plain token is
  // used as it is.
  async decryptTokens<T extends Partial<Integration>>(integration: T) {
    return integration
      ? this._encryptionService.decryptFields(
          integration,
          integrationEncryptedFields
        )
      : integration;
  }

  // One page of the encryptTokensWorkflow: encrypts the tokens that are still
  // stored plain. New tokens are already stored encrypted, this is for the
  // ones that were stored before the encryption.
  async encryptStoredTokens(afterId?: string) {
    if (!this._encryptionService.canEncrypt()) {
      // a configuration that has to change first, no retry will fix it
      throw ApplicationFailure.nonRetryable(
        'The encryption is off, set ENCRYPTION_PROVIDER and remove ENCRYPTION_READ_ONLY'
      );
    }

    const integrations = await this._integrationRepository.getPlainTokens(
      afterId
    );

    // A channel that cannot be encrypted is counted and skipped, it must not
    // stop all the channels after it
    let changed = 0;
    let failed = 0;
    for (const integration of integrations) {
      try {
        if (
          await this._integrationRepository.encryptStoredTokens(integration)
        ) {
          changed++;
        }
      } catch (err) {
        failed++;
        console.error(
          `Could not encrypt the stored tokens of integration ${integration.id}:`,
          (err as Error)?.message
        );
      }
    }

    return {
      changed,
      failed,
      lastId: integrations[integrations.length - 1]?.id,
    };
  }

  async findFreeDateTime(
    orgId: string,
    integrationsId?: string
  ): Promise<number[]> {
    const findTimes = await this._integrationRepository.getPostingTimes(
      orgId,
      integrationsId
    );
    return uniq(
      findTimes.reduce((all: any, current: any) => {
        return [
          ...all,
          ...JSON.parse(current.postingTimes).map(
            (p: { time: number }) => p.time
          ),
        ];
      }, [] as number[])
    );
  }
}
