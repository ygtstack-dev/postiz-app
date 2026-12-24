import {
  BadRequestException,
  HttpException,
  Injectable,
  NotFoundException,
  ValidationPipe,
} from '@nestjs/common';
import { PostsRepository } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.repository';
import { CreatePostDto } from '@gitroom/nestjs-libraries/dtos/posts/create.post.dto';
import { MediaDto } from '@gitroom/nestjs-libraries/dtos/media/media.dto';
import dayjs from 'dayjs';
import { IntegrationManager } from '@gitroom/nestjs-libraries/integrations/integration.manager';
import {
  Integration,
  Post,
  Media,
  From,
  CreationMethod,
  State,
} from '@prisma/client';
import { GetPostsDto } from '@gitroom/nestjs-libraries/dtos/posts/get.posts.dto';
import { GetPostsListDto } from '@gitroom/nestjs-libraries/dtos/posts/get.posts.list.dto';
import { SearchPostsDto } from '@gitroom/nestjs-libraries/dtos/posts/search.posts.dto';
import {
  groupBy,
  mapValues,
  orderBy,
  shuffle,
  sumBy,
  uniq,
  uniqBy,
} from 'lodash';
import { v4 as uuidv4, v5 as uuidv5 } from 'uuid';
import { CreateGeneratedPostsDto } from '@gitroom/nestjs-libraries/dtos/generator/create.generated.posts.dto';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import { makeId } from '@gitroom/nestjs-libraries/services/make.is';
import utc from 'dayjs/plugin/utc';
import timezone from 'dayjs/plugin/timezone';
import { MediaService } from '@gitroom/nestjs-libraries/database/prisma/media/media.service';
import { ShortLinkService } from '@gitroom/nestjs-libraries/short-linking/short.link.service';
import { CreateTagDto } from '@gitroom/nestjs-libraries/dtos/posts/create.tag.dto';
import {
  minifyPostsList,
  minifyPosts,
} from '@gitroom/helpers/utils/posts.list.minify';
import { getSsrfSafeAxios } from '@gitroom/nestjs-libraries/dtos/webhooks/ssrf.safe.dispatcher';
import sharp from 'sharp';
import { UploadFactory } from '@gitroom/nestjs-libraries/upload/upload.factory';
import { Readable } from 'stream';
import { resolve, sep } from 'path';
import { OpenaiService } from '@gitroom/nestjs-libraries/openai/openai.service';
dayjs.extend(utc);
dayjs.extend(timezone);
import * as Sentry from '@sentry/nestjs';
import { TemporalService } from 'nestjs-temporal-core';
import { TypedSearchAttributes } from '@temporalio/common';
import {
  organizationId,
  postId as postIdSearchParam,
} from '@gitroom/nestjs-libraries/temporal/temporal.search.attribute';
import { AnalyticsData } from '@gitroom/nestjs-libraries/integrations/social/social.integrations.interface';
import { timer } from '@gitroom/helpers/utils/timer';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import {
  BadBody,
  RefreshToken,
  refusalMessage,
} from '@gitroom/nestjs-libraries/integrations/social.abstract';
import {
  fetchLinkPreview,
  LinkPreview,
} from '@gitroom/nestjs-libraries/openai/extract.content.service';
import { RefreshIntegrationService } from '@gitroom/nestjs-libraries/integrations/refresh.integration.service';
import { hasExtension } from '@gitroom/helpers/utils/has.extension';
import { firstLink, stripLinks } from '@gitroom/helpers/utils/strip.links';
import { OrganizationService } from '@gitroom/nestjs-libraries/database/prisma/organizations/organization.service';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { stripHtmlValidation } from '@gitroom/helpers/utils/strip.html.validation';
import { postContentPlainText } from '@gitroom/helpers/utils/sanitize.post.content';
import { CreatePublicCommentDto } from '@gitroom/nestjs-libraries/dtos/comments/add.comment.dto';
import { UploadCaptionsDto } from '@gitroom/nestjs-libraries/dtos/posts/upload.captions.dto';
import { AddVideoLanguageDto } from '@gitroom/nestjs-libraries/dtos/posts/video.languages.dto';
import { countLength } from '@gitroom/helpers/utils/count.length';
import { AutomationService } from '@gitroom/nestjs-libraries/database/prisma/automations/automation.service';
import { NotificationService } from '@gitroom/nestjs-libraries/database/prisma/notifications/notification.service';
import { ChatNotificationsService } from '@gitroom/nestjs-libraries/database/prisma/notifications/chat-notifications.service';
import { WebhooksService } from '@gitroom/nestjs-libraries/database/prisma/webhooks/webhooks.service';
import { createHash } from 'crypto';

type PostWithConditionals = Post & {
  integration?: Integration;
  childrenPost: Post[];
};

// how long before its time a post is checked, and how many in one go
const UPCOMING_HOURS = 6;
const UPCOMING_PAGE = 50;

// how long an idempotency key is remembered, and how long a request may take
const IDEMPOTENCY_HOURS = 24;
const IDEMPOTENCY_LEASE_SECONDS = 10 * 60;

@Injectable()
export class PostsService {
  private storage = UploadFactory.createStorage();
  constructor(
    private _postRepository: PostsRepository,
    private _integrationManager: IntegrationManager,
    private _integrationService: IntegrationService,
    private _mediaService: MediaService,
    private _shortLinkService: ShortLinkService,
    private _openaiService: OpenaiService,
    private _temporalService: TemporalService,
    private _refreshIntegrationService: RefreshIntegrationService,
    private _automationService: AutomationService,
    private _notificationService: NotificationService,
    private _webhooksService: WebhooksService,
    private _organizationService: OrganizationService,
    private _chatNotificationsService: ChatNotificationsService
  ) {}

  searchForMissingThreeHoursPosts() {
    return this._postRepository.searchForMissingThreeHoursPosts();
  }

  countOverduePosts(hours: number) {
    return this._postRepository.countOverduePosts(hours);
  }

  getPostState(id: string) {
    return this._postRepository.getPostState(id);
  }

  updatePost(id: string, postId: string, releaseURL: string) {
    return this._postRepository.updatePost(id, postId, releaseURL);
  }

  // true when no other post of the channel has a note yet: checked before
  // saving, so two posts noted at once both count as first rather than none
  async setNote(id: string, note: string) {
    const first = !(await this._postRepository.channelHasOtherNote(id));
    await this._postRepository.setNote(id, note);
    return first;
  }

  updateResolvedRelease(
    id: string,
    orgId: string,
    releaseId: string,
    releaseURL: string
  ) {
    return this._postRepository.updateResolvedRelease(
      id,
      orgId,
      releaseId,
      releaseURL
    );
  }

  async getMissingContent(
    orgId: string,
    postId: string,
    forceRefresh = false
  ): Promise<{ id: string; url: string }[]> {
    const post = await this._postRepository.getPostById(postId, orgId);
    if (!post || post.releaseId !== 'missing') {
      return [];
    }

    const integrationProvider = this._integrationManager.getSocialIntegration(
      post.integration.providerIdentifier
    );

    if (!integrationProvider.missing) {
      return [];
    }

    const getIntegration = post.integration!;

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
        await this._integrationService.disconnectChannel(orgId, getIntegration);
        return [];
      }
    }

    try {
      return await integrationProvider.missing(
        getIntegration.internalId,
        getIntegration.token
      );
    } catch (e) {
      console.log(e);
      if (e instanceof RefreshToken) {
        return this.getMissingContent(orgId, postId, true);
      }
    }

    return [];
  }

  async getPostById(postId: string, orgId: string) {
    return this._postRepository.getPostById(postId, orgId);
  }

  async getPostTimeline(postId: string, orgId: string) {
    return this._postRepository.getPostTimeline(postId, orgId);
  }

  // Whether the post is on a channel of one of these providers
  async isPostOfProviders(orgId: string, postId: string, providers: string[]) {
    const post = await this._postRepository.getPostTimeline(postId, orgId);
    return (
      !!post?.integration &&
      providers.includes(post.integration.providerIdentifier)
    );
  }

  async updateReleaseId(orgId: string, postId: string, releaseId: string) {
    const post = await this._postRepository.getPostById(postId, orgId);

    // the URL is a bonus: connecting must not fail when it cannot be fetched
    let releaseURL: string | undefined;
    if (post?.releaseId === 'missing') {
      try {
        releaseURL = await this._integrationManager
          .getSocialIntegration(post.integration.providerIdentifier)
          .releaseUrl?.(
            post.integration.token,
            String(releaseId),
            post.integration
          );
      } catch (e) {
        console.log(e);
      }
    }

    return this._postRepository.updateReleaseId(
      postId,
      orgId,
      releaseId,
      releaseURL
    );
  }

  async resolveRelease(
    orgId: string,
    post: {
      id: string;
      releaseId: string;
      releaseURL: string;
      settings: string;
      integration: Integration;
    }
  ) {
    const integrationProvider = this._integrationManager.getSocialIntegration(
      post.integration.providerIdentifier
    );

    const resolved = await integrationProvider.resolveReleaseId?.(
      post.integration.token,
      post.releaseId,
      post.integration,
      JSON.parse(post.settings || '{}'),
      post.releaseURL
    );
    if (
      !resolved ||
      !('postId' in resolved) ||
      resolved.postId === post.releaseId
    ) {
      return {
        releaseId: post.releaseId,
        releaseURL: post.releaseURL,
        pending: !!resolved && 'pending' in resolved,
        unavailable: !!resolved && 'unavailable' in resolved,
      };
    }

    await this._postRepository.updateResolvedRelease(
      post.id,
      orgId,
      resolved.postId,
      resolved.releaseURL
    );
    return {
      releaseId: resolved.postId,
      releaseURL: resolved.releaseURL,
      pending: false,
      unavailable: false,
    };
  }

  async getReleaseURL(
    orgId: string,
    postId: string,
    forceRefresh = false
  ): Promise<{
    releaseURL: string;
    pending?: boolean;
    unavailable?: boolean;
    reconnect?: boolean;
  }> {
    const post = await this._postRepository.getPostById(postId, orgId);
    if (!post || !post.releaseURL) {
      return { releaseURL: '' };
    }

    const integrationProvider = this._integrationManager.getSocialIntegration(
      post.integration.providerIdentifier
    );

    if (!integrationProvider.resolveReleaseId) {
      return { releaseURL: post.releaseURL };
    }

    const getIntegration = post.integration!;

    // only refreshed once the platform rejects the token, so a post that is
    // already resolved never reaches the platform
    if (forceRefresh) {
      const data = await this._refreshIntegrationService.refresh(
        getIntegration
      );
      if (!data) {
        return { releaseURL: post.releaseURL, reconnect: true };
      }

      const { accessToken } = data;

      if (accessToken) {
        getIntegration.token = accessToken;

        if (integrationProvider.refreshWait) {
          await timer(10000);
        }
      } else {
        await this._integrationService.disconnectChannel(orgId, getIntegration);
        return { releaseURL: post.releaseURL, reconnect: true };
      }
    }

    try {
      const { releaseURL, pending, unavailable } = await this.resolveRelease(
        orgId,
        post
      );
      return { releaseURL, pending, unavailable };
    } catch (e) {
      console.log(e);
      if (e instanceof RefreshToken && !forceRefresh) {
        return this.getReleaseURL(orgId, postId, true);
      }
    }

    return { releaseURL: post.releaseURL, pending: true };
  }

  // A post that is live as a video, with its settings
  private async publishedVideo(orgId: string, postId: string) {
    const post = await this._postRepository.getPostById(postId, orgId);
    if (!post || post.deletedAt || post.integration?.organizationId !== orgId) {
      throw new HttpException(
        { code: 'post_not_found', message: 'Post not found' },
        404
      );
    }

    if (
      post.state !== 'PUBLISHED' ||
      !post.releaseId ||
      post.releaseId === 'missing'
    ) {
      throw new HttpException(
        {
          code: 'captions_not_published',
          message: 'Captions can only be added to a published post',
        },
        400
      );
    }

    const media: { path?: string }[] = JSON.parse(post.image || '[]');
    if (!media.some((item) => hasExtension(item?.path, 'mp4'))) {
      throw new HttpException(
        { code: 'captions_not_video', message: 'The post has no video' },
        400
      );
    }

    let settings: { captions?: string; captions_language?: string } = {};
    try {
      settings = JSON.parse(post.settings || '{}') || {};
    } catch (e) {
      settings = {};
    }
    return { post, videoId: post.releaseId, settings };
  }

  // The channel of the post adds the captions to the video it published; only
  // the platform's answer reaches the app, never the request (it has the token)
  async uploadCaptions(orgId: string, postId: string, body: UploadCaptionsDto) {
    const { post, videoId, settings } = await this.publishedVideo(
      orgId,
      postId
    );
    // a language left out is the one the post was published with, or the
    // one the platform takes first (tr on YouTube, tr_TR on Facebook)
    const language =
      body.language ||
      settings.captions_language ||
      this._integrationManager.getSocialIntegration(
        post.integration?.providerIdentifier
      )?.captionsLanguage;
    if (!language) {
      throw new HttpException(
        {
          code: 'captions_invalid',
          message: 'Give the language of the captions',
        },
        400
      );
    }

    try {
      return {
        result: await this._integrationService.uploadCaptions(
          post.integrationId,
          videoId,
          { srt: body.captions, language },
          orgId
        ),
      };
    } catch (err) {
      if (err instanceof RefreshToken) {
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
          { code: 'captions_refused', message: refusalMessage(err) },
          400
        );
      }

      throw err;
    }
  }

  // The texts of the video as they are on the platform now, and the languages
  // it has them in
  async videoLanguages(orgId: string, postId: string) {
    const { post, videoId } = await this.publishedVideo(orgId, postId);
    const texts = await this._integrationService.videoTexts(
      orgId,
      post.integrationId,
      videoId
    );
    return {
      ...texts,
      language:
        texts.language ||
        this._integrationManager.getSocialIntegration(
          post.integration?.providerIdentifier
        )?.captionsLanguage ||
        '',
    };
  }

  // The captions to translate: those the post was published with, else those
  // of the video
  async videoCaptions(orgId: string, postId: string, language: string) {
    const { post, videoId, settings } = await this.publishedVideo(
      orgId,
      postId
    );
    // tr, tr-TR and tr_TR are the same captions to translate
    const base = (code?: string) => code?.toLowerCase().split(/[-_]/)[0];
    if (
      settings.captions &&
      base(settings.captions_language) === base(language)
    ) {
      return { captions: settings.captions };
    }
    return {
      captions: await this._integrationService.videoCaptions(
        orgId,
        post.integrationId,
        videoId,
        language
      ),
    };
  }

  async addVideoLanguage(
    orgId: string,
    postId: string,
    { from, captions, ...texts }: AddVideoLanguageDto
  ) {
    const { post, videoId } = await this.publishedVideo(orgId, postId);
    await this._integrationService.addVideoLanguage(
      orgId,
      post.integrationId,
      videoId,
      from,
      texts
    );
    if (!captions) {
      return { captions: null };
    }
    const { result } = await this.uploadCaptions(orgId, postId, {
      captions,
      language: texts.language,
    });
    return { captions: result };
  }

  async checkPostAnalytics(
    orgId: string,
    postId: string,
    date: number,
    forceRefresh = false,
    // a job without a user: a failed refresh leaves the channel as it is
    quiet = false
  ): Promise<AnalyticsData[] | { missing: true }> {
    const post = await this._postRepository.getPostById(postId, orgId);
    if (!post || !post.releaseId) {
      return [];
    }

    if (post.releaseId === 'missing') {
      return { missing: true };
    }

    const integrationProvider = this._integrationManager.getSocialIntegration(
      post.integration.providerIdentifier
    );

    if (!integrationProvider.postAnalytics) {
      return [];
    }

    const getIntegration = await this.analyticsChannel(
      orgId,
      post.integration!,
      forceRefresh,
      quiet
    );
    if (!getIntegration) {
      return [];
    }

    const getIntegrationData = await ioRedis.get(
      `integration:${orgId}:${post.id}:${date}`
    );
    if (getIntegrationData && !quiet) {
      return JSON.parse(getIntegrationData);
    }

    try {
      const { releaseId } = await this.resolveRelease(orgId, post);

      const loadAnalytics = this._integrationService.withPeriodTotals(
        await integrationProvider.postAnalytics(
          getIntegration.internalId,
          getIntegration.token,
          releaseId,
          date,
          getIntegration
        )
      );
      await ioRedis.set(
        `integration:${orgId}:${post.id}:${date}`,
        JSON.stringify(loadAnalytics),
        'EX',
        !process.env.NODE_ENV || process.env.NODE_ENV === 'development'
          ? 1
          : 3600
      );
      return loadAnalytics;
    } catch (e) {
      // Retry once with a refreshed token
      if (e instanceof RefreshToken && !forceRefresh) {
        return this.checkPostAnalytics(orgId, postId, date, true, quiet);
      }
      console.log(e);
    }

    return [];
  }

  // What a platform only has days later about a post, for the time from its
  // publication to an age. undefined when it could not be asked.
  async delayedPostAnalytics(
    orgId: string,
    postId: string,
    hours: number,
    forceRefresh = false
  ): Promise<{ metrics: AnalyticsData[]; missing: boolean } | undefined> {
    const post = await this._postRepository.getPostById(postId, orgId);
    if (!post?.releaseId || post.releaseId === 'missing') {
      return undefined;
    }

    const integrationProvider = this._integrationManager.getSocialIntegration(
      post.integration.providerIdentifier
    );
    if (!integrationProvider.delayedPostAnalytics) {
      return undefined;
    }

    const channel = await this.analyticsChannel(
      orgId,
      post.integration!,
      forceRefresh,
      true
    );
    if (!channel) {
      return undefined;
    }

    const from = post.publishedAt || post.publishDate;
    try {
      const { metrics, missing } =
        await integrationProvider.delayedPostAnalytics(
          channel.token,
          post.releaseId,
          from,
          dayjs(from).add(hours, 'hour').toDate(),
          channel
        );
      return {
        metrics: this._integrationService.withPeriodTotals(metrics),
        missing,
      };
    } catch (err) {
      if (err instanceof RefreshToken && !forceRefresh) {
        return this.delayedPostAnalytics(orgId, postId, hours, true);
      }
      throw err;
    }
  }

  // The channel with a token its analytics can be asked with, undefined when
  // it has none
  private async analyticsChannel(
    orgId: string,
    getIntegration: Integration,
    forceRefresh: boolean,
    quiet: boolean
  ): Promise<Integration | undefined> {
    // A deleted channel is neither refreshed nor called
    if (getIntegration.deletedAt) {
      return undefined;
    }

    const integrationProvider = this._integrationManager.getSocialIntegration(
      getIntegration.providerIdentifier
    );
    if (
      (dayjs(getIntegration?.tokenExpiration).isBefore(dayjs()) &&
        !integrationProvider.noRefreshBeforeCall) ||
      forceRefresh
    ) {
      const data = await this._refreshIntegrationService.refresh(
        getIntegration,
        '',
        quiet
      );
      if (!data) {
        return undefined;
      }

      const { accessToken } = data;

      if (accessToken) {
        getIntegration.token = accessToken;

        if (integrationProvider.refreshWait) {
          await timer(10000);
        }
      } else {
        await this._integrationService.disconnectChannel(orgId, getIntegration);
        return undefined;
      }
    }

    return getIntegration;
  }

  // The channel's latest published posts of the period with each one's
  // metrics, for the analytics page. Loaded one after another, so a token
  // refresh made by the first post is reused by the next ones instead of
  // racing it; each post's metrics are cached like the statistics modal's.
  async getChannelPostsAnalytics(
    orgId: string,
    integrationId: string,
    date: number
  ) {
    const days = date > 0 ? date : 7;

    // Nothing to load for a channel that can't be called or has no post metrics
    const integration = await this._integrationService.getIntegrationById(
      orgId,
      integrationId
    );
    if (
      !integration ||
      integration.deletedAt ||
      integration.disabled ||
      integration.refreshNeeded ||
      !this._integrationManager.getSocialIntegration(
        integration.providerIdentifier
      )?.postAnalytics
    ) {
      return [];
    }

    const posts = await this._postRepository.getPublishedPostsByIntegration(
      orgId,
      integrationId,
      dayjs().subtract(days, 'day').toDate(),
      10
    );

    const list = [];
    for (const post of posts) {
      const analytics = await this.checkPostAnalytics(orgId, post.id, days);

      let media: { path?: string; thumbnail?: string } | undefined;
      try {
        media = JSON.parse(post.image || '[]')?.[0];
      } catch (err) {
        media = undefined;
      }

      list.push({
        id: post.id,
        // by characters, so an emoji or a styled letter is never cut in half
        content: Array.from(
          stripHtmlValidation('normal', post.content || '', true)
        )
          .slice(0, 200)
          .join(''),
        image: media?.thumbnail || media?.path || '',
        publishDate: post.publishDate,
        releaseURL: post.releaseURL,
        analytics: Array.isArray(analytics)
          ? analytics
              .filter((metric) => !metric.curve)
              .map((metric) => ({
                ...(metric.key ? { key: metric.key } : {}),
                label: metric.label,
                total: metric.total ?? String(metric.data?.[0]?.total ?? ''),
                ...(metric.average ? { average: true } : {}),
                ...(metric.ratio ? { ratio: true } : {}),
              }))
          : [],
      });
    }

    return list;
  }

  async getStatistics(orgId: string, id: string) {
    const getPost = await this.getPostsRecursively(id, true, orgId, true);
    const content = getPost.map((p) => p.content);
    const shortLinksTracking = await this._shortLinkService.getStatistics(
      content
    );

    return {
      clicks: shortLinksTracking,
    };
  }

  async mapTypeToPost(
    body: CreatePostDto,
    organization: string,
    replaceDraft: boolean = false
  ): Promise<CreatePostDto> {
    if (!body?.posts?.every((p) => p?.integration?.id)) {
      throw new BadRequestException('All posts must have an integration id');
    }

    const mappedValues = {
      ...body,
      type: replaceDraft ? 'schedule' : body?.type,
      posts: await Promise.all(
        body?.posts?.map(async (post) => {
          const integration = await this._integrationService.getIntegrationById(
            organization,
            post.integration.id
          );

          if (!integration || integration.deletedAt) {
            throw new BadRequestException(
              `Integration with id ${post.integration.id} not found`
            );
          }

          return {
            type: replaceDraft ? 'schedule' : body?.type,
            ...post,
            settings: {
              ...(post.settings || ({} as any)),
              __type: integration.providerIdentifier,
            },
          };
        }) || []
      ),
    };

    const validationPipe = new ValidationPipe({
      skipMissingProperties: false,
      transform: true,
      transformOptions: {
        enableImplicitConversion: true,
      },
    });

    return await validationPipe.transform(mappedValues, {
      type: 'body',
      metatype: CreatePostDto,
    });
  }

  async getPostsRecursively(
    id: string,
    includeIntegration = false,
    orgId?: string,
    isFirst?: boolean
  ): Promise<PostWithConditionals[]> {
    const post = await this._postRepository.getPost(
      id,
      includeIntegration,
      orgId,
      isFirst
    );

    if (!post) {
      return [];
    }

    return [
      post!,
      ...(post?.childrenPost?.length
        ? await this.getPostsRecursively(
            post?.childrenPost?.[0]?.id,
            false,
            orgId,
            false
          )
        : []),
    ];
  }

  // the card of the public preview: read only for the link saved in the post,
  // never a url its viewer chose, and cached as every view would fetch it
  async getPreviewLinkCard(post: {
    settings: string | null;
    image: string | null;
    integration?: { providerIdentifier: string } | null;
  }) {
    const provider = this._integrationManager.getSocialIntegration(
      post.integration?.providerIdentifier || ''
    );
    const settings = JSON.parse(post.settings || '{}');
    const url = provider?.linkPreviewUrl
      ? provider.linkPreviewUrl(settings)
      : provider?.autoLinkPreview
      ? settings?.url
      : undefined;
    if (!url || JSON.parse(post.image || '[]').length) {
      return null;
    }

    const cached = await ioRedis.get(`link-preview:${url}`);
    if (cached) {
      return JSON.parse(cached) as LinkPreview | null;
    }

    const preview = await fetchLinkPreview(url);
    await ioRedis.set(
      `link-preview:${url}`,
      JSON.stringify(preview),
      'EX',
      3600
    );
    return preview;
  }

  async getPosts(
    orgId: string,
    query: GetPostsDto,
    includeAttachments = false,
    providers?: string[]
  ) {
    return (
      await this._postRepository.getPosts(
        orgId,
        query,
        includeAttachments,
        providers
      )
    ).map(
      // only the calendar asks for it
      ({ hasVideo, ...post }) => post
    );
  }

  async getPostsPage(
    orgId: string,
    query: GetPostsDto,
    pageSize: number,
    providers?: string[]
  ) {
    const rows = await this.getPosts(
      orgId,
      query,
      !!query.includeAttachments,
      providers
    );
    const all = !query.includeAttachments
      ? rows
      : rows.map(({ image, ...post }: any) => {
          let attachments = [];
          try {
            attachments = JSON.parse(image || '[]');
          } catch (err) {}
          return {
            ...post,
            attachments: (Array.isArray(attachments) ? attachments : [])
              .filter((a: any) => a?.path)
              .map((a: any) => ({
                ...(a.id ? { id: a.id } : {}),
                path: a.path,
                ...(a.alt ? { alt: a.alt } : {}),
                ...(a.thumbnail ? { thumbnail: a.thumbnail } : {}),
                ...(a.thumbnailTimestamp !== undefined &&
                a.thumbnailTimestamp !== null
                  ? { thumbnailTimestamp: a.thumbnailTimestamp }
                  : {}),
              })),
          };
        });
    if (query.page === undefined) {
      return { posts: all, total: all.length, hasMore: false };
    }

    const sorted = all.sort(
      (a: any, b: any) =>
        dayjs(a.publishDate).valueOf() - dayjs(b.publishDate).valueOf() ||
        a.id.localeCompare(b.id)
    );

    return {
      posts: sorted.slice(query.page * pageSize, (query.page + 1) * pageSize),
      total: all.length,
      page: query.page,
      limit: pageSize,
      hasMore: (query.page + 1) * pageSize < all.length,
    };
  }

  async getPostsMinified(orgId: string, query: GetPostsDto) {
    return minifyPosts({
      posts: await this._postRepository.getPosts(orgId, query),
    });
  }

  async getPostsList(orgId: string, query: GetPostsListDto) {
    return minifyPostsList(
      await this._postRepository.getPostsList(orgId, query)
    );
  }

  searchPosts(orgId: string, query: SearchPostsDto) {
    return this._postRepository.searchPosts(orgId, query);
  }

  async updateMedia(id: string, imagesList: any[], convertToJPEG = false) {
    try {
      let imageUpdateNeeded = false;
      const getImageList = await Promise.all(
        (
          await Promise.all(
            (imagesList || []).map(async (p: any) => {
              if (!p.id) {
                return p;
              }

              if (!p.path) {
                imageUpdateNeeded = true;
                return this._mediaService.getMediaById(p.id);
              }

              // the normalizer may have replaced the file after the post was
              // composed; a record still processing publishes the original
              const fresh = await this._mediaService.getMediaById(p.id);
              if (fresh?.status === 'ready' && fresh.path !== p.path) {
                imageUpdateNeeded = true;
                return { ...p, name: fresh.name, path: fresh.path };
              }

              return p;
            })
          )
        )
          .filter((m) => this.isAllowedMediaPath(m?.path))
          .map((m) => {
            return {
              ...m,
              url:
                m.path.indexOf('http') === -1
                  ? process.env.FRONTEND_URL +
                    '/' +
                    process.env.NEXT_PUBLIC_UPLOAD_STATIC_DIRECTORY +
                    m.path
                  : m.path,
              type: 'image',
              path:
                m.path.indexOf('http') === -1
                  ? process.env.UPLOAD_DIRECTORY + m.path
                  : m.path,
            };
          })
          .map(async (m) => {
            if (!convertToJPEG) {
              return m;
            }

            if (hasExtension(m.path, 'png')) {
              imageUpdateNeeded = true;
              // the media url is user-influenced, so it goes through the same
              // SSRF-safe client as the providers' media reads
              const response = await getSsrfSafeAxios().get(m.url, {
                responseType: 'arraybuffer',
              });

              const imageBuffer = Buffer.from(response.data);

              // Use sharp to get the metadata of the image
              const buffer = await sharp(imageBuffer)
                .jpeg({ quality: 100 })
                .toBuffer();

              const { path, originalname } = await this.storage.uploadFile({
                buffer,
                mimetype: 'image/jpeg',
                size: buffer.length,
                path: '',
                fieldname: '',
                destination: '',
                stream: new Readable(),
                filename: '',
                originalname: '',
                encoding: '',
              });

              return {
                ...m,
                name: originalname,
                url:
                  path.indexOf('http') === -1
                    ? process.env.FRONTEND_URL +
                      '/' +
                      process.env.NEXT_PUBLIC_UPLOAD_STATIC_DIRECTORY +
                      path
                    : path,
                type: 'image',
                path:
                  path.indexOf('http') === -1
                    ? process.env.UPLOAD_DIRECTORY + path
                    : path,
              };
            }

            return m;
          })
      );

      if (imageUpdateNeeded) {
        await this._postRepository.updateImages(
          id,
          JSON.stringify(getImageList)
        );
      }

      return getImageList;
    } catch (err: any) {
      return (imagesList || []).filter((m) =>
        this.isAllowedMediaPath(m?.path)
      );
    }
  }

  // a media path that isn't a remote url is read straight from the worker's
  // disk, so it has to resolve inside UPLOAD_DIRECTORY
  private isAllowedMediaPath(path: unknown) {
    if (typeof path !== 'string' || /^https?:\/\//.test(path)) {
      return true;
    }

    // containing "http" anywhere skips the UPLOAD_DIRECTORY prefix, and the
    // providers would then read it relative to the working directory
    if (path.indexOf('http') > -1) {
      return false;
    }

    const base = resolve(String(process.env.UPLOAD_DIRECTORY));
    const filePath = resolve(process.env.UPLOAD_DIRECTORY + path);
    return filePath.startsWith(base + sep);
  }

  async getPostGroupDebugExport(orgId: string, group: string) {
    const loadAll = await this._postRepository.getPostsByGroup(orgId, group);
    const errors = await this._postRepository.getErrorsByPostIds(
      loadAll.map((p) => p.id)
    );
    const posts = this.arrangePostsByGroup(loadAll, undefined);
    const rootPost = posts[0] as any;

    return {
      type: 'draft' as const,
      shortLink: false,
      date: rootPost.publishDate.toISOString(),
      tags:
        rootPost.tags?.map((t: any) => ({
          value: t.tag.id,
          label: t.tag.name,
        })) || [],
      posts: [
        {
          integration: { id: 'REPLACE_WITH_LOCAL_INTEGRATION_ID' },
          group: rootPost.group,
          settings: JSON.parse(rootPost.settings || '{}'),
          value: posts.map((post) => ({
            content: post.content,
            image: JSON.parse(post.image || '[]'),
            delay: post.delay || 0,
          })),
        },
      ],
      _debug: {
        providerIdentifier: rootPost.integration?.providerIdentifier,
        providerName: rootPost.integration?.name,
        state: rootPost.state,
        error: rootPost.error,
        errors: errors.map((e) => ({
          message: e.message,
          platform: e.platform,
          body: e.body,
          createdAt: e.createdAt,
        })),
        originalGroup: group,
        originalPublishDate: rootPost.publishDate,
        exportedAt: new Date().toISOString(),
      },
    };
  }

  async getPostsByGroup(orgId: string, group: string) {
    const loadAll = await this._postRepository.getPostsByGroup(orgId, group);
    const posts = this.arrangePostsByGroup(loadAll, undefined);
    if (!posts.length) {
      throw new NotFoundException('Post not found');
    }

    const batch = posts[0].batchId
      ? await this._postRepository.getPostsByBatch(
          orgId,
          posts[0].batchId,
          group
        )
      : [];

    // the other channels the post was created with, the editor holds one
    // post per channel, and a channel that repeats differently is its own post
    const siblings = uniqBy(
      Object.values(groupBy(batch, (post) => post.group))
        .map((batchPosts) => this.arrangePostsByGroup(batchPosts, undefined))
        .filter(
          (batchPosts) =>
            batchPosts.length &&
            batchPosts[0].integrationId !== posts[0].integrationId &&
            batchPosts[0].intervalInDays === posts[0].intervalInDays
        ),
      (batchPosts) => batchPosts[0].integrationId
    );

    return {
      ...(await this.groupForEditor(posts)),
      siblings: await Promise.all(
        siblings.map((batchPosts) => this.groupForEditor(batchPosts))
      ),
    };
  }

  // the post as the editor loads it, its channel without the tokens
  private async groupForEditor(
    posts: PostWithConditionals[],
    convertToJPEG = false
  ) {
    return {
      group: posts?.[0]?.group,
      posts: await Promise.all(
        (posts || []).map(async ({ integration, ...post }) => ({
          ...post,
          ...(integration
            ? {
                integration: {
                  id: integration.id,
                  name: integration.name,
                  picture: integration.picture,
                  providerIdentifier: integration.providerIdentifier,
                  profile: integration.profile,
                },
              }
            : {}),
          image: await this.updateMedia(
            post.id,
            JSON.parse(post.image || '[]'),
            convertToJPEG
          ),
        }))
      ),
      integrationPicture: posts[0]?.integration?.picture,
      integration: posts[0].integrationId,
      // the editor keeps the automation with the channel's settings, it is
      // taken out of them again when the post is saved
      settings: {
        ...JSON.parse(posts[0].settings || '{}'),
        ...(posts[0].automationId
          ? { automationId: posts[0].automationId }
          : {}),
      },
    };
  }

  arrangePostsByGroup(all: any, parent?: string): PostWithConditionals[] {
    const findAll = all
      .filter((p: any) =>
        !parent ? !p.parentPostId : p.parentPostId === parent
      )
      .map(({ integration, ...all }: any) => ({
        ...all,
        ...(!parent ? { integration } : {}),
      }));

    return [
      ...findAll,
      ...(findAll.length
        ? findAll.flatMap((p: any) => this.arrangePostsByGroup(all, p.id))
        : []),
    ];
  }

  async getPost(orgId: string, id: string, convertToJPEG = false) {
    const posts = await this.getPostsRecursively(id, true, orgId, true);
    if (!posts?.[0]) {
      throw new NotFoundException('Post not found');
    }

    return this.groupForEditor(posts, convertToJPEG);
  }

  async getOldPosts(orgId: string, date: string) {
    return this._postRepository.getOldPosts(orgId, date);
  }

  public async updateTags(orgId: string, post: Post[]): Promise<Post[]> {
    const plainText = JSON.stringify(post);
    const extract = Array.from(
      plainText.match(/\(post:[a-zA-Z0-9-_]+\)/g) || []
    );
    if (!extract.length) {
      return post;
    }

    const ids = (extract || []).map((e) =>
      e.replace('(post:', '').replace(')', '')
    );
    const urls = await this._postRepository.getPostUrls(orgId, ids);
    const replaceTags = (text: string, escape = (url: string) => url) =>
      ids.reduce((acc, value) => {
        const findUrl = urls?.find?.((u) => u.id === value)?.releaseURL || '';
        return acc.replace(new RegExp(`\\(post:${value}\\)`, 'g'), () =>
          escape(findUrl.split(',')[0])
        );
      }, text);

    // the release url is whatever the platform answered, so it only goes where
    // a tag is written, the content and the settings (escaped for their json),
    // and never into the media list, which was validated before this runs
    return post.map((p) => ({
      ...p,
      content: p.content && replaceTags(p.content),
      settings:
        p.settings &&
        replaceTags(p.settings, (url) => JSON.stringify(url).slice(1, -1)),
    }));
  }

  public async checkInternalPlug(
    integration: Integration,
    orgId: string,
    id: string,
    settings: any
  ) {
    const plugs = Object.entries(settings).filter(([key]) => {
      return key.indexOf('plug-') > -1;
    });

    if (plugs.length === 0) {
      return [];
    }

    const parsePlugs = plugs.reduce((all, [key, value]) => {
      const [_, name, identifier] = key.split('--');
      all[name] = all[name] || { name };
      all[name][identifier] = value;
      return all;
    }, {} as any);

    const list: {
      name: string;
      integrations: { id: string }[];
      delay: string;
      active: boolean;
    }[] = Object.values(parsePlugs);

    return (list || []).flatMap((trigger) => {
      return (trigger?.integrations || []).flatMap((int) => ({
        type: 'internal-plug',
        post: id,
        originalIntegration: integration.id,
        integration: int.id,
        plugName: trigger.name,
        orgId: orgId,
        delay: +trigger.delay,
        information: trigger,
      }));
    });
  }

  public async checkPlugs(
    orgId: string,
    providerName: string,
    integrationId: string
  ) {
    const loadAllPlugs = this._integrationManager.getAllPlugs();
    const getPlugs = await this._integrationService.getPlugs(
      orgId,
      integrationId
    );

    const currentPlug = loadAllPlugs.find((p) => p.identifier === providerName);

    return getPlugs
      .filter((plug) => {
        return currentPlug?.plugs?.some(
          (p: any) => p.methodName === plug.plugFunction
        );
      })
      .map((plug) => {
        const runPlug = currentPlug?.plugs?.find(
          (p: any) => p.methodName === plug.plugFunction
        )!;
        return {
          type: 'global',
          plugId: plug.id,
          delay: runPlug.runEveryMilliseconds,
          totalRuns: runPlug.totalRuns,
        };
      });
  }

  async deletePost(orgId: string, group: string) {
    const post = await this._postRepository.deletePost(orgId, group);

    if (post?.id) {
      try {
        const workflows = this._temporalService.client
          .getRawClient()
          ?.workflow.list({
            query: `postId="${post.id}" AND ExecutionStatus="Running"`,
          });

        for await (const executionInfo of workflows) {
          try {
            const workflow =
              await this._temporalService.client.getWorkflowHandle(
                executionInfo.workflowId
              );
            if (
              workflow &&
              (await workflow.describe()).status.name !== 'TERMINATED'
            ) {
              await workflow.terminate();
            }
          } catch (err) {}
        }
      } catch (err) {}

      return { id: post.id };
    }

    return { error: true };
  }

  async countPostsFromDay(orgId: string, date: Date) {
    return this._postRepository.countPostsFromDay(orgId, date);
  }

  getPostByForWebhookId(id: string, integrationId: string) {
    return this._postRepository.getPostByForWebhookId(id, integrationId);
  }

  async startWorkflow(
    taskQueue: string,
    postId: string,
    orgId: string,
    state: State
  ) {
    try {
      const workflows = this._temporalService.client
        .getRawClient()
        ?.workflow.list({
          query: `postId="${postId}" AND ExecutionStatus="Running"`,
        });

      for await (const executionInfo of workflows) {
        try {
          const workflow = await this._temporalService.client.getWorkflowHandle(
            executionInfo.workflowId
          );
          if (
            workflow &&
            (await workflow.describe()).status.name !== 'TERMINATED'
          ) {
            await workflow.terminate();
          }
        } catch (err) {}
      }
    } catch (err) {}

    if (state === 'DRAFT') {
      return;
    }

    try {
      await this._temporalService.client
        .getRawClient()
        ?.workflow.start('postWorkflowV113', {
          workflowId: `post_${postId}`,
          taskQueue: 'main',
          workflowIdConflictPolicy: 'TERMINATE_EXISTING',
          args: [
            {
              taskQueue: taskQueue,
              postId: postId,
              organizationId: orgId,
            },
          ],
          typedSearchAttributes: new TypedSearchAttributes([
            {
              key: postIdSearchParam,
              value: postId,
            },
            {
              key: organizationId,
              value: orgId,
            },
          ]),
        });
    } catch (err) {}
  }

  // Starts the publish workflow of a post that has none, a running one stays
  async ensureWorkflow(taskQueue: string, postId: string, orgId: string) {
    await this._temporalService.client
      .getRawClient()
      .workflow.signalWithStart('postWorkflowV113', {
        workflowId: `post_${postId}`,
        taskQueue: 'main',
        signal: 'poke',
        workflowIdConflictPolicy: 'USE_EXISTING',
        signalArgs: [],
        args: [
          {
            taskQueue,
            postId,
            organizationId: orgId,
          },
        ],
        typedSearchAttributes: new TypedSearchAttributes([
          {
            key: postIdSearchParam,
            value: postId,
          },
          {
            key: organizationId,
            value: orgId,
          },
        ]),
      });
  }

  // The run that waits to publish the post
  async publishRun(postId: string) {
    try {
      const { status, runId } = await this._temporalService.client
        .getRawClient()
        .workflow.getHandle(`post_${postId}`)
        .describe();
      return status.name === 'RUNNING' ? runId : undefined;
    } catch (err) {
      return undefined;
    }
  }

  /**
   * Server-side validation that used to live on the client (`checkValidity` +
   * the manage modal loop). Runs the provider's settings DTO validation, the
   * provider `checkValidity` (media rules) and the empty-content / too-long
   * character checks. Returns one result per post so the frontend can show the
   * same toasts it did before — and so `/posts` can refuse to create invalid
   * posts.
   */
  async validatePosts(
    orgId: string,
    posts: Array<{
      integration: { id: string };
      value: Array<{
        content?: string;
        image?: Array<{ path: string; thumbnail?: string }>;
      }>;
      settings?: any;
    }>
  ) {
    return Promise.all(
      (posts || []).map(async (post) => {
        const integration = await this._integrationService.getIntegrationById(
          orgId,
          post?.integration?.id
        );

        if (!integration || integration.deletedAt) {
          throw new BadRequestException(
            `Integration with id ${post?.integration?.id} not found`
          );
        }

        const provider = this._integrationManager.getSocialIntegration(
          integration.providerIdentifier
        );

        let additionalSettings: any[] = [];
        try {
          additionalSettings = JSON.parse(
            integration.additionalSettings || '[]'
          );
        } catch {
          additionalSettings = [];
        }

        const settings = post.settings || {};
        const media = (post.value || []).map((p) => p.image || []);

        // Settings DTO validation — mirrors the client `form.trigger()`.
        let valid = true;
        let settingsError = '';
        if (provider?.dto) {
          const instance = plainToInstance(provider.dto, settings, {
            enableImplicitConversion: false,
          });
          const validationErrors = await validate(instance as object, {
            skipMissingProperties: false,
          });
          settingsError = this.firstValidationError(validationErrors);
          valid = validationErrors.length === 0;
        }

        // Provider-specific media validation (the old client `checkValidity`).
        let errors: string | true = true;
        let checkFailed = false;
        try {
          errors = await provider.checkValidity(
            media,
            settings,
            additionalSettings
          );
        } catch (err: any) {
          errors = err?.message || 'Invalid media';
          checkFailed = true;
        }

        const maximumCharacters = provider.maxLength(
          additionalSettings,
          settings
        );

        const emptyContent = (post.value || []).some((a) => {
          const strip = stripHtmlValidation('normal', a.content || '', true);
          const length = countLength(integration.providerIdentifier, strip);
          return length === 0 && (a.image || []).length === 0;
        });

        const tooLong = (post.value || []).some((a) => {
          const strip = stripHtmlValidation('normal', a.content || '', true);
          const counted = countLength(integration.providerIdentifier, strip);
          return counted > (maximumCharacters || 1000000);
        });

        return {
          id: integration.id,
          identifier: integration.providerIdentifier,
          name: integration.name,
          valid,
          settingsError,
          errors,
          checkFailed,
          emptyContent,
          tooLong,
          maximumCharacters,
        };
      })
    );
  }

  // Tells about the posts due soon that would not go out as they are: their
  // channel, their files or their settings. It changes neither the post nor the
  // channel. Returns the cursor of the next page, null after the last.
  async checkUpcomingPosts(cursor?: string) {
    const posts = await this._postRepository.getUpcomingPosts(
      UPCOMING_HOURS,
      UPCOMING_PAGE,
      cursor
    );
    const channels = new Map<string, string | undefined>();
    const atRisk: ((typeof posts)[number] & {
      problems: string[];
      key: string;
    })[] = [];
    const warnings: Parameters<ChatNotificationsService['atRisk']>[0] = [];

    for (const post of posts) {
      try {
        const channel = post.integration.id;
        if (!channels.has(channel)) {
          channels.set(
            channel,
            await this._integrationService.channelProblem(
              post.organizationId,
              channel
            )
          );
        }

        const channelProblem = channels.get(channel);
        const problems = [
          channelProblem,
          ...(await this.postProblems(
            post.organizationId,
            post.id,
            channel
          ).catch((err) => {
            // the post of a removed channel cannot be checked
            if (!channelProblem) {
              throw err;
            }
            return [];
          })),
        ].filter((problem): problem is string => !!problem);
        if (!problems.length) {
          continue;
        }

        warnings.push({
          id: post.id,
          organizationId: post.organizationId,
          publishDate: post.publishDate,
          problems,
        });

        // the same problem of the same date is told once
        const key = `post-at-risk:${post.id}:${createHash('sha256')
          .update(JSON.stringify([post.publishDate, problems]))
          .digest('hex')
          .slice(0, 16)}`;
        if (!(await ioRedis.get(key))) {
          atRisk.push({ ...post, problems, key });
        }
      } catch (err) {
        console.error(
          `Could not check the upcoming post ${post.id}:`,
          (err as Error)?.message
        );
      }
    }

    // it knows itself what it told, a message that was refused goes out later
    await this._chatNotificationsService.atRisk(warnings);

    // one notification for the posts of a channel with the same problem
    const grouped = Object.values(
      groupBy(atRisk, (p) => JSON.stringify([p.integration.id, p.problems]))
    );
    for (const [first, ...others] of grouped) {
      await this._notificationService.inAppNotification(
        first.organizationId,
        'A scheduled post needs your attention',
        `Your post on ${first.integration.name} planned for ${dayjs
          .utc(first.publishDate)
          .format('YYYY-MM-DD HH:mm')} UTC${
          others.length ? ` (and ${others.length} more)` : ''
        } will probably not be published: ${first.problems.join(
          '; '
        )}. Please fix it before then ${process.env.FRONTEND_URL}/launches`,
        true,
        false,
        'fail'
      );

      for (const { key, organizationId, ...post } of [first, ...others]) {
        await this._webhooksService.notify(
          organizationId,
          'post.at_risk',
          post.integration.id,
          key.replace('post-at-risk:', ''),
          async () => [post]
        );
        await ioRedis.set(key, '1', 'EX', 48 * 60 * 60);
      }
    }

    return posts.length === UPCOMING_PAGE ? posts[posts.length - 1].id : null;
  }

  private async postProblems(orgId: string, id: string, channel: string) {
    const posts = await this.getPostsRecursively(id, false, orgId, true);
    if (!posts.length) {
      return [];
    }

    const value = posts.map((post) => ({
      content: post.content,
      image: JSON.parse(post.image || '[]') as {
        path: string;
        thumbnail?: string;
      }[],
    }));
    const [validation] = await this.validatePosts(orgId, [
      {
        integration: { id: channel },
        settings: JSON.parse(posts[0].settings || '{}'),
        value,
      },
    ]);

    return [
      ...(await this.missingFiles(this.filesOf(posts).paths)).map(
        (file) => `the file ${file} is missing`
      ),
      ...(validation.emptyContent ? ['the post is empty'] : []),
      ...(validation.valid
        ? []
        : [validation.settingsError || 'the settings are not valid']),
      // a check that broke off, a file it could not download, says nothing
      ...(validation.errors === true || validation.checkFailed
        ? []
        : [validation.errors]),
      ...(validation.tooLong ? ['the post is too long'] : []),
    ];
  }

  // The names of the files that are gone, not of the ones it could not look at
  private async missingFiles(paths: string[]) {
    const files = paths.filter((path) => this.storage.isStoredUrl(path));

    const missing: string[] = [];
    for (const path of files) {
      const size = await this.storage.fileSize(path).catch(() => 0);
      if (size === undefined) {
        missing.push(path.split('/').pop()!);
      }
    }
    return missing;
  }

  /** Returns the first class-validator message (incl. nested children), or ''. */
  private firstValidationError(errors: any[]): string {
    for (const e of errors || []) {
      if (e?.constraints) {
        return Object.values(e.constraints as Record<string, string>)[0] || '';
      }
      const child = e?.children?.length
        ? this.firstValidationError(e.children)
        : '';
      if (child) {
        return child;
      }
    }
    return '';
  }

  // Runs a create request once per key, a repeated one gets the posts of the
  // first. The key names the batch the posts are saved in: when the answer was
  // lost (a restart, no Redis) the posts themselves tell what happened.
  async createPostOnce(
    orgId: string,
    key: string,
    request: { posts?: any[]; tags?: { label?: string }[] | null },
    create: (batchId: string) => Promise<any[]>,
    // the ones the posts are saved with, a set can bring its own
    requestTags = async () => request.tags
  ): Promise<{ posts: any[]; replayed: boolean }> {
    const refuse = (status: number, code: string, message: string) =>
      new HttpException({ code, message }, status);

    if (!/^[\x21-\x7e]{1,255}$/.test(key)) {
      throw refuse(
        400,
        'idempotency_key_invalid',
        'The Idempotency-Key must have 1 to 255 characters without spaces'
      );
    }

    // what replaces a post stays in the batch of that post, where a lost answer
    // could not be found again
    if (
      request.posts?.some(
        (post) => post?.group || post?.value?.some?.((item: any) => item?.id)
      )
    ) {
      throw refuse(
        400,
        'idempotency_new_posts_only',
        'An Idempotency-Key only protects new posts, send the request without the group and the ids of its posts or without the key'
      );
    }

    // a key used again after its time gets a batch of its own, the editor opens
    // the posts of a batch together
    const period = Math.floor(
      Date.now() / (IDEMPOTENCY_HOURS * 60 * 60 * 1000)
    );
    const [batchId, previousBatchId] = [period, period - 1].map((number) =>
      uuidv5(`${orgId}:${number}:${key}`, uuidv5.URL)
    );
    const redisKey = `idempotency:posts:${uuidv5(
      `${orgId}:${key}`,
      uuidv5.URL
    )}`;
    const fingerprint = createHash('sha256')
      .update(JSON.stringify(request))
      .digest('hex');

    const token = uuidv4();
    const claimed = await ioRedis.set(
      redisKey,
      JSON.stringify({ fingerprint, token }),
      'EX',
      IDEMPOTENCY_LEASE_SECONDS,
      'NX'
    );
    if (!claimed) {
      const record = JSON.parse((await ioRedis.get(redisKey)) || 'null');
      if (record && record.fingerprint !== fingerprint) {
        throw refuse(
          422,
          'idempotency_mismatch',
          'The Idempotency-Key was used for another request'
        );
      }
      if (!record?.posts) {
        throw refuse(
          409,
          'idempotency_in_progress',
          'The first request with this Idempotency-Key still runs, try again in a few seconds. When the server stopped during that request this can last 10 minutes'
        );
      }
      return { posts: record.posts, replayed: true };
    }

    try {
      // a batch is as old as its first post, a comment added later is not
      const rows = Object.values(
        groupBy(
          await this._postRepository.getPostsOfBatches(orgId, [
            batchId,
            previousBatchId,
          ]),
          'batchId'
        )
      )
        .filter(
          ([oldest]) =>
            Date.now() - oldest.createdAt.getTime() <
            IDEMPOTENCY_HOURS * 60 * 60 * 1000
        )
        .flat();
      const channels = groupBy(
        request.posts || [],
        (post) => post?.integration?.id
      );
      if (rows.some(({ integrationId }) => !channels[integrationId])) {
        throw refuse(
          422,
          'idempotency_mismatch',
          'The Idempotency-Key was used for another request'
        );
      }

      // The first post of each channel, a comment removed in the calendar since
      // looks like one that was deleted. An edit can also have added comments.
      const firsts = mapValues(channels, (wanted, channel) =>
        orderBy(
          orderBy(
            rows.filter(
              (row) => row.integrationId === channel && !row.parentPostId
            ),
            [(row) => !!row.deletedAt]
          ).slice(0, wanted.length),
          'createdAt'
        )
      );
      const incomplete = Object.entries(channels).some(
        ([channel, wanted]) =>
          firsts[channel].length < wanted.length ||
          rows.filter((row) => row.integrationId === channel).length <
            sumBy(wanted, (post) => post?.value?.length || 0)
      );
      const saved = (request.posts || []).flatMap(
        (post) => firsts[post?.integration?.id].shift() || []
      );
      if (
        rows.length &&
        (incomplete ||
          (saved.some((post) => !post._count.tags) &&
            (await this.hasTags(orgId, await requestTags()))))
      ) {
        throw refuse(
          409,
          'idempotency_outcome_unknown',
          `The first request with this Idempotency-Key stopped while it saved these posts: ${saved
            .map((post) => post.id)
            .join(', ')}. Check them before you send a new key`
        );
      }
      for (const post of saved.filter(
        ({ state, deletedAt }) => state === 'QUEUE' && !deletedAt
      )) {
        await this.ensureWorkflow(
          post.integration.providerIdentifier.split('-')[0].toLowerCase(),
          post.id,
          orgId
        );
      }

      const posts = saved.length
        ? saved.map((post) => ({
            postId: post.id,
            integration: post.integrationId,
          }))
        : await create(batchId);
      await ioRedis.set(
        redisKey,
        JSON.stringify({ fingerprint, posts }),
        'EX',
        IDEMPOTENCY_HOURS * 60 * 60
      );
      return { posts, replayed: !!saved.length };
    } catch (err) {
      // not when it took so long that another request has the key now
      const record = JSON.parse((await ioRedis.get(redisKey)) || 'null');
      if (record?.token === token) {
        await ioRedis.del(redisKey);
      }
      throw err;
    }
  }

  // a tag the organization doesn't have is left out when a post is saved
  private async hasTags(orgId: string, tags?: { label?: string }[] | null) {
    const names = (tags || []).map((tag) => tag?.label).filter(Boolean);
    return (
      !!names.length &&
      (await this._postRepository.getTags(orgId)).some(({ name }) =>
        names.includes(name)
      )
    );
  }

  async createPost(
    orgId: string,
    body: CreatePostDto,
    creationMethod: CreationMethod,
    keepGroup = false,
    batchId: string = uuidv4()
  ): Promise<any[]> {
    const postList = [];

    // the files the edits may take out of their posts, read before they change
    const editedIds = body.posts
      .flatMap((post) => (post.value || []).map((value) => value.id))
      .filter(Boolean);
    const previous = editedIds.length
      ? await this._postRepository.postsFiles(orgId, editedIds)
      : [];
    // a published post keeps the files it went out with, the media cleanup may
    // have removed them since
    const published = this.filesOf(
      body.type === 'update'
        ? previous.filter((post) => post.state === 'PUBLISHED')
        : []
    );

    // a file the media cleanup removed can't be published again, the post is
    // refused before anything is saved
    const media = this.filesOf(body.posts);
    await this.refuseDeletedMedia(orgId, media, published);

    // an automation of another organization or platform is never attached,
    // and one that was deleted since the editor loaded the post is removed
    for (const post of body.posts) {
      if (
        post.automationId &&
        !(await this._automationService.canAttach(
          orgId,
          post.automationId,
          (post.settings as any)?.__type
        ))
      ) {
        post.automationId = '';
      }
    }

    const autoLinkPreview =
      body.posts.some(
        (post) =>
          this._integrationManager.getSocialIntegration(
            (post.settings as any)?.__type
          )?.autoLinkPreview
      ) &&
      !!(await this._organizationService.getAutoLinkPreview(orgId))
        ?.autoLinkPreview;

    for (const post of body.posts) {
      // the posts to update can't belong to another organization, an id that
      // doesn't exist yet is a new post (the editor makes one for every post)
      const postIds = [
        ...new Set((post.value || []).map((p) => p.id).filter(Boolean)),
      ];
      if (
        postIds.length &&
        (await this._postRepository.countPostsOfOtherOrganizations(
          orgId,
          postIds
        ))
      ) {
        throw new NotFoundException('Post not found');
      }

      const provider = this._integrationManager.getSocialIntegration(
        (post.settings as any)?.__type
      );
      const removeLinks = !!provider?.stripLinks?.(post.settings);

      // a post without media gets its first link as the link preview card,
      // unless the settings already hold a url ("" keeps it without a card)
      if (
        autoLinkPreview &&
        provider?.autoLinkPreview &&
        post.settings &&
        (post.settings as any).url === undefined &&
        !post.value?.[0]?.image?.length
      ) {
        const link = firstLink(post.value?.[0]?.content);
        if (link) {
          (post.settings as any).url = link;
        }
      }

      const messages = (post.value || []).map((p) => p.content);
      // No point shortlinking links on platforms that strip them out anyway
      const updateContent =
        !body.shortLink || removeLinks
          ? messages
          : await this._shortLinkService.convertTextToShortLinks(
              orgId,
              messages
            );

      post.value = (post.value || []).map((p, i) => ({
        ...p,
        content: removeLinks ? stripLinks(updateContent[i]) : updateContent[i],
      }));

      // the media cleanup may have removed a file since the check above, and
      // waits until the post is saved to look at its files again
      const { posts } = await this._mediaService.holdMediaCleanup(
        orgId,
        async () => {
          await this.refuseDeletedMedia(orgId, this.filesOf([post]), published);
          return this._postRepository.createOrUpdatePost(
            body.type,
            orgId,
            body.type === 'now'
              ? dayjs().format('YYYY-MM-DDTHH:mm:00')
              : post.date || body.date,
            post,
            body.tags,
            creationMethod,
            body.inter,
            keepGroup,
            batchId
          );
        }
      );

      if (!posts?.length) {
        return [] as any[];
      }

      // the platform sends the comments only to a subscribed channel, saving a
      // post is also the moment to renew a subscription the platform dropped
      if (post.automationId) {
        this._automationService
          .subscribeIntegration(orgId, post.integration.id)
          .catch(() => {});
      }

      const existingIds = (post.value || []).map((p) => p.id).filter(Boolean);
      await this.detachStaleAnchors(
        posts.filter((p) => existingIds.includes(p.id))
      );

      // the media cleanup counts the days of a file taken out from now; a
      // file still in a post of this save, by its id or its path, is not
      const detached = this.filesOf(
        previous.filter((one) => postIds.includes(one.id)),
        media
      );
      if (detached.ids.length || detached.paths.length) {
        await this._mediaService
          .markDetached(orgId, detached.ids, detached.paths)
          .catch((err) =>
            console.error('Could not mark the files taken out of a post', err)
          );
      }

      if (body.type !== 'update') {
        this.startWorkflow(
          post.settings.__type.split('-')[0].toLowerCase(),
          posts[0].id,
          orgId,
          posts[0].state
        ).catch((err) => {});
      }

      Sentry.metrics.count('post_created', 1);
      postList.push({
        postId: posts[0].id,
        integration: post.integration.id,
      });
    }

    return postList;
  }

  // The ids and the paths of the files posts name, as stored or as sent: their
  // media, the covers and the files of the settings. A tool attaches a file
  // under an id of its own, only its path names it then, so a file `except`
  // has by one of the two is left out.
  private filesOf(
    posts: object[],
    except: { ids: string[]; paths: string[] } = { ids: [], paths: [] }
  ) {
    const files: { id?: string; path: string }[] = [];
    const collect = (value: any) => {
      if (!value || typeof value !== 'object') {
        return;
      }
      if (typeof value.path === 'string') {
        files.push(value);
        if (typeof value.thumbnail === 'string') {
          files.push({ path: value.thumbnail });
        }
      }
      Object.values(value).forEach(collect);
    };
    for (const post of posts as any[]) {
      for (const field of [
        post.image,
        ...(post.value || []).map((value: any) => value.image),
        post.settings,
      ]) {
        try {
          collect(typeof field === 'string' ? JSON.parse(field) : field);
        } catch (err) {
          /** a field that is not a list of files **/
        }
      }
    }

    const named = files.filter(
      ({ id, path }) =>
        path && !except.ids.includes(id!) && !except.paths.includes(path)
    );
    return {
      ids: uniq(named.flatMap(({ id }) => (id ? [id] : []))),
      paths: uniq(named.map(({ path }) => path)),
    };
  }

  private async refuseDeletedMedia(
    orgId: string,
    files: { ids: string[]; paths: string[] },
    except: { ids: string[]; paths: string[] } = { ids: [], paths: [] }
  ) {
    const ids = files.ids.filter((id) => !except.ids.includes(id));
    const paths = files.paths.filter((path) => !except.paths.includes(path));
    if (
      (ids.length || paths.length) &&
      (await this._mediaService.unavailableMedia(orgId, ids, paths)).length
    ) {
      throw new HttpException(
        {
          code: 'media_deleted',
          message:
            'A file of this post was deleted from the media library. Remove it and choose the file again.',
        },
        400
      );
    }
  }

  // Runs a change that puts a post back in the queue: no file of its thread
  // may be gone, and the media cleanup waits until the change is saved
  private requeue<T>(
    orgId: string,
    post: { group: string },
    save: () => Promise<T>
  ) {
    return this._mediaService.holdMediaCleanup(orgId, async () => {
      await this.refuseDeletedMedia(
        orgId,
        this.filesOf(
          await this._postRepository.getPostsByGroup(orgId, post.group)
        )
      );
      return save();
    });
  }

  // Update ONLY the provider settings of a not-yet-published post (scheduled or
  // draft). The passed keys are merged into the existing settings; content and
  // publish date stay as they are, so the running publish workflow is left
  // untouched (type "update"). Shared by the agent/MCP tool and the public API
  // PUT /posts/:id/settings so both go through one path.
  async updatePostSettings(
    orgId: string,
    postId: string,
    settings: Record<string, any>,
    creationMethod: CreationMethod
  ) {
    return this.updateUnpublishedPost(
      orgId,
      postId,
      { settings },
      creationMethod
    );
  }

  // Same as updatePostSettings for the media of the main post: the passed list
  // replaces the existing one, an empty list removes all of it.
  async updatePostAttachments(
    orgId: string,
    postId: string,
    attachments: MediaDto[],
    creationMethod: CreationMethod
  ) {
    return this.updateUnpublishedPost(
      orgId,
      postId,
      { image: attachments },
      creationMethod
    );
  }

  // Ordered as post -> comments, root includes integration and tags.
  private async getUnpublishedPost(orgId: string, postId: string) {
    const ordered = await this.getPostsRecursively(postId, true, orgId, true);

    const [root] = ordered;
    if (!root) {
      throw new NotFoundException('Post not found');
    }

    if (root.parentPostId) {
      throw new BadRequestException(
        'This id belongs to a comment, pass the id of the main post'
      );
    }

    if (root.state !== 'QUEUE' && root.state !== 'DRAFT') {
      throw new BadRequestException(
        'Only scheduled posts that were not published yet (or drafts) can be updated'
      );
    }

    if (
      root.state === 'QUEUE' &&
      dayjs.utc(root.publishDate).isBefore(dayjs.utc())
    ) {
      throw new BadRequestException(
        'The publish time of this post already passed, it cannot be updated'
      );
    }

    return ordered;
  }

  private async updateUnpublishedPost(
    orgId: string,
    postId: string,
    changes: { settings?: Record<string, any>; image?: MediaDto[] },
    creationMethod: CreationMethod
  ): Promise<{ postId: string; publishDate: string }> {
    const ordered = await this.getUnpublishedPost(orgId, postId);
    const [root] = ordered;

    const integration = (root as any).integration;

    let existingSettings: Record<string, any>;
    try {
      existingSettings = JSON.parse(root.settings || '{}');
    } catch (err) {
      existingSettings = {};
    }

    // Merge: only the passed keys change, everything else stays.
    const mergedSettings = {
      ...existingSettings,
      ...(changes.settings || {}),
      __type: integration.providerIdentifier,
    };

    // Keep the existing content/ids so the posts are updated in place (the
    // workflow identity is preserved) - only the passed changes differ.
    const value = ordered.map((p) => {
      let image = [];
      try {
        image = JSON.parse(p.image || '[]');
      } catch (err) {}
      return {
        id: p.id,
        content: p.content,
        delay: p.delay || 0,
        image: p.id === root.id && changes.image ? changes.image : image,
      };
    });

    // Same server-side validation as the dashboard / public create route.
    const [validation] = await this.validatePosts(orgId, [
      {
        integration: { id: integration.id },
        settings: mergedSettings,
        value: value.map((p) => ({ content: p.content, image: p.image })),
      },
    ]);

    if (validation.emptyContent) {
      throw new BadRequestException(
        `${validation.name}: Your post should have at least one character or one image.`
      );
    }

    if (root.state !== 'DRAFT') {
      if (!validation.valid) {
        throw new BadRequestException(
          `${validation.name}: ${
            validation.settingsError || 'Please fix your settings'
          }`
        );
      }

      if (validation.errors !== true) {
        throw new BadRequestException(
          `${validation.name}: ${validation.errors}`
        );
      }

      if (validation.tooLong) {
        throw new BadRequestException(
          `${validation.name}: The maximum characters is ${validation.maximumCharacters}`
        );
      }
    }

    const date = dayjs.utc(root.publishDate).format('YYYY-MM-DDTHH:mm:ss');

    const [output] = await this.createPost(
      orgId,
      {
        date,
        // In-place update: keep the current state and leave the running
        // publish workflow alone.
        type: 'update',
        shortLink: false,
        tags: ((root as any).tags || []).map((t: any) => ({
          value: t.tag.name,
          label: t.tag.name,
        })),
        posts: [
          {
            integration,
            group: root.group,
            settings: mergedSettings,
            value,
          },
        ],
      } as any,
      creationMethod,
      // Keep the group stable: a client may have the calendar open while the
      // post is updated out of band, and the calendar links posts by group.
      true
    );

    if (!output) {
      throw new BadRequestException('Failed to update the post');
    }

    return {
      postId: output.postId,
      publishDate: date,
    };
  }

  async separatePosts(content: string, len: number) {
    return this._openaiService.separatePosts(content, len);
  }

  async changeState(id: string, state: State, err?: any, body?: any) {
    return this._postRepository.changeState(id, state, err, body);
  }

  // The post when the error a workflow stored on it is the end of the publish.
  // A publish that failed without an explanation is stored too, but tried again:
  // when that fails for good the workflow stores a text. After the publish
  // nothing is tried again.
  async failedPost(id: string, err: any) {
    return this.isFinal(err)
      ? this._postRepository.getFailedPostForWebhook(id)
      : null;
  }

  private isFinal(err: any) {
    return (
      typeof err === 'string' ||
      ['bad_body', 'refresh_token'].includes(err?.cause?.type) ||
      !!err?.cause?.timeoutType ||
      this.isAfterPublish(err)
    );
  }

  private isAfterPublish(err: any) {
    return (
      !!err?.activityType &&
      !['postSocial', 'postSocialPending', 'postComment'].includes(
        err.activityType
      )
    );
  }

  getPostsOfDays(orgId: string, from: Date, to: Date) {
    return this._postRepository.getPostsOfDays(orgId, from, to);
  }

  // The posts whose publish ended in an error. An online one is on the
  // platform, only something after the publish did not work.
  async getFailedPosts(
    orgId: string,
    filter: Parameters<PostsRepository['getFailedPosts']>[1]
  ) {
    return (await this._postRepository.getFailedPosts(orgId, filter)).flatMap(
      ({ id, publishDate, error, reason, failedAt, ...post }) => {
        let err: any = error || '';
        try {
          err = JSON.parse(err);
        } catch (e) {
          // a text of the workflow
        }
        // The workflows up to 1.1.0 store nothing when their last try failed,
        // those up to 1.0.5 try again after a timeout too. The next try has
        // ended after an hour, but the one of a comment waits for its delay
        // first, and this error stays on the post when it works.
        const triedAgain =
          !this.isFinal(err) ||
          (!!err?.cause?.timeoutType && err.activityType === 'postSocial');
        if (
          triedAgain &&
          (err?.activityType === 'postComment' ||
            dayjs.utc().diff(failedAt, 'minute') < 60)
        ) {
          return [];
        }

        // a post that is planned again keeps the release of the time before
        const interval = post.intervalInDays || 0;
        const planned = dayjs.utc(publishDate);
        const latest = !interval
          ? planned
          : planned.add(
              Math.floor(
                dayjs.utc(post.updatedAt).diff(planned, 'day') / interval
              ) * interval,
              'day'
            );
        const online =
          !!(post.releaseId || post.releaseURL) &&
          (!post.publishedAt || !latest.isAfter(post.publishedAt));

        return [
          {
            id,
            failedAt,
            reason,
            online,
            code: this.failureCode(err),
          },
        ];
      }
    );
  }

  private failureCode(err: any) {
    const { type, details } = err?.cause || {};
    if (
      err === 'Refresh channel needed' ||
      (type === 'refresh_token' && !this.isAfterPublish(err))
    ) {
      return 'reconnect' as const;
    }
    if (err === 'Channel disabled') {
      return 'disabled' as const;
    }

    // the platform may have it, only a refusal says that it does not
    const unconfirmed =
      typeof err === 'string'
        ? [
            'Could not confirm the post status',
            'Could not publish after several attempts',
          ].includes(err)
        : type !== 'bad_body' || details?.[0]?.unconfirmed;
    return unconfirmed ? ('unconfirmed' as const) : undefined;
  }

  async changePostStatus(
    orgId: string,
    id: string,
    status: 'draft' | 'schedule'
  ) {
    const getPostById = await this._postRepository.getPostById(id, orgId);
    if (!getPostById) {
      throw new BadRequestException('Post not found');
    }

    const state: State = status === 'draft' ? 'DRAFT' : 'QUEUE';
    const save = () => this._postRepository.changeState(id, state);
    await (state === 'QUEUE' ? this.requeue(orgId, getPostById, save) : save());

    try {
      await this.startWorkflow(
        getPostById.integration.providerIdentifier.split('-')[0].toLowerCase(),
        getPostById.id,
        orgId,
        state
      );
    } catch (err) {}

    return { id, state };
  }

  // Move a not-yet-published post (scheduled or draft) to a new date, like
  // dragging it on the calendar: content, settings and state stay, a scheduled
  // post restarts its workflow for the new date and a draft stays a draft.
  // The date is the local time in the timezone, UTC when none is passed. One
  // whose time passed, or passes while it is moved, may be on its way to the
  // platform: a new workflow would publish it a second time.
  async updatePostDate(
    orgId: string,
    postId: string,
    date: string,
    timezone?: string
  ): Promise<{ postId: string; publishDate: string }> {
    const post = await this._postRepository.getPostById(postId, orgId);
    if (!post || post.deletedAt || post.parentPostId) {
      throw new HttpException(
        {
          code: 'post_not_found',
          message: 'Post not found, pass the id of the main post',
        },
        404
      );
    }
    if (
      post.state !== 'DRAFT' &&
      (post.state !== 'QUEUE' ||
        dayjs(post.publishDate).isBefore(dayjs().add(1, 'minute')))
    ) {
      throw new HttpException(
        {
          code: 'post_not_movable',
          message:
            'Only a draft or a scheduled post that goes out in more than a minute can be moved',
        },
        409
      );
    }

    const newDate = this.dateInTimezone(date, timezone);
    if (!newDate.isAfter(dayjs.utc())) {
      throw new HttpException(
        {
          code: 'date_in_past',
          message:
            'The new date already passed, pass a date in the future',
        },
        400
      );
    }

    const waited = await this.publishRun(postId);
    await this.changeDate(orgId, postId, newDate.toISOString(), 'update');
    const waits = await this.publishRun(postId);
    // the old run would still publish at the old date: with that date back on
    // the post, a request sent again is refused once it did
    if (post.state === 'QUEUE' && (!waits || waits === waited)) {
      await this._postRepository.changeDate(
        orgId,
        postId,
        dayjs(post.publishDate).toISOString(),
        false,
        'update'
      );
      throw new HttpException(
        {
          code: 'post_not_scheduled',
          message:
            'The publish could not be moved, the post keeps its date. Send the request again',
        },
        503
      );
    }

    return {
      postId,
      publishDate: newDate.utc().format('YYYY-MM-DDTHH:mm:ss'),
    };
  }

  private dateInTimezone(date: string, timezone?: string) {
    const invalid = (message: string) =>
      new HttpException({ code: 'invalid_date', message }, 400);

    if (!timezone) {
      const utcDate = dayjs.utc(date);
      if (!utcDate.isValid()) {
        throw invalid('Invalid date');
      }
      return utcDate;
    }

    // the local time in the timezone, so it can't carry an offset of its own
    if (!/^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?)?$/.test(date)) {
      throw invalid(
        'Pass the date as YYYY-MM-DDTHH:mm:ss without an offset (Z or +hh:mm) when you pass a timezone, it is the local time in that timezone'
      );
    }

    try {
      return dayjs.tz(date, timezone);
    } catch (err) {
      throw invalid('Invalid timezone');
    }
  }

  async changeDate(
    orgId: string,
    id: string,
    date: string,
    action: 'schedule' | 'update' = 'schedule'
  ) {
    const getPostById = await this._postRepository.getPostById(id, orgId);
    const queued = getPostById.state === 'QUEUE';

    if (queued && action !== 'schedule' && dayjs(date).isBefore(dayjs())) {
      throw new BadRequestException(
        'A scheduled post cannot be moved to a date that already passed'
      );
    }

    // schedule: Set status to QUEUE and change date (reschedule the post)
    // update: Just change the date without changing the status
    const save = () =>
      this._postRepository.changeDate(
        orgId,
        id,
        date,
        getPostById.state === 'DRAFT',
        action
      );
    const newDate = await (action === 'schedule' &&
    getPostById.state !== 'DRAFT'
      ? this.requeue(orgId, getPostById, save)
      : save());

    // A scheduled post always waits for its new date
    if (action === 'schedule' || queued) {
      try {
        await this.startWorkflow(
          getPostById.integration.providerIdentifier
            .split('-')[0]
            .toLowerCase(),
          getPostById.id,
          orgId,
          getPostById.state === 'DRAFT' ? 'DRAFT' : 'QUEUE'
        );
      } catch (err) {}
    }

    return newDate;
  }

  async generatePostsDraft(orgId: string, body: CreateGeneratedPostsDto) {
    const getAllIntegrations = (
      await this._integrationService.getIntegrationsList(orgId)
    ).filter((f) => !f.disabled && f.providerIdentifier !== 'reddit');

    // const posts = chunk(body.posts, getAllIntegrations.length);
    const allDates = dayjs()
      .isoWeek(body.week)
      .year(body.year)
      .startOf('isoWeek');

    const dates = [...new Array(7)].map((_, i) => {
      return allDates.add(i, 'day').format('YYYY-MM-DD');
    });

    const findTime = (): string => {
      const totalMinutes = Math.floor(Math.random() * 144) * 10;

      // Convert total minutes to hours and minutes
      const hours = Math.floor(totalMinutes / 60);
      const minutes = totalMinutes % 60;

      // Format hours and minutes to always be two digits
      const formattedHours = hours.toString().padStart(2, '0');
      const formattedMinutes = minutes.toString().padStart(2, '0');
      const randomDate =
        shuffle(dates)[0] + 'T' + `${formattedHours}:${formattedMinutes}:00`;

      if (dayjs(randomDate).isBefore(dayjs())) {
        return findTime();
      }

      return randomDate;
    };

    for (const integration of getAllIntegrations) {
      for (const toPost of body.posts) {
        const group = makeId(10);
        const randomDate = findTime();

        await this.createPost(
          orgId,
          {
            type: 'draft',
            date: randomDate,
            order: '',
            shortLink: false,
            tags: [],
            posts: [
              {
                group,
                integration: {
                  id: integration.id,
                },
                settings: {
                  __type: integration.providerIdentifier as any,
                  title: '',
                  tags: [],
                  subreddit: [],
                },
                value: [
                  ...toPost.list.map((l) => ({
                    id: '',
                    content: l.post,
                    delay: 0,
                    image: [],
                  })),
                  {
                    id: '',
                    delay: 0,
                    content: `Check out the full story here:\n${
                      body.postId || body.url
                    }`,
                    image: [],
                  },
                ],
              },
            ],
          },
          'WEB'
        );
      }
    }
  }

  findAllExistingCategories() {
    return this._postRepository.findAllExistingCategories();
  }

  findAllExistingTopicsOfCategory(category: string) {
    return this._postRepository.findAllExistingTopicsOfCategory(category);
  }

  findPopularPosts(category: string, topic?: string) {
    return this._postRepository.findPopularPosts(category, topic);
  }

  async findFreeDateTime(orgId: string, integrationId?: string) {
    const findTimes = await this._integrationService.findFreeDateTime(
      orgId,
      integrationId
    );
    return this.findFreeDateTimeRecursive(
      orgId,
      findTimes.length ? findTimes : [120, 400, 700],
      dayjs.utc().startOf('day'),
      0
    );
  }

  async createPopularPosts(post: {
    category: string;
    topic: string;
    content: string;
    hook: string;
  }) {
    return this._postRepository.createPopularPosts(post);
  }

  private async findFreeDateTimeRecursive(
    orgId: string,
    times: number[],
    date: dayjs.Dayjs,
    daysChecked: number
  ): Promise<string> {
    // stop searching after a year so an empty times list can never recurse forever
    if (daysChecked > 365) {
      return date
        .clone()
        .add(times[0] || 0, 'minutes')
        .format('YYYY-MM-DDTHH:mm:00');
    }

    const list = await this._postRepository.getPostsCountsByDates(
      orgId,
      times,
      date
    );

    if (!list.length) {
      return this.findFreeDateTimeRecursive(
        orgId,
        times,
        date.add(1, 'day'),
        daysChecked + 1
      );
    }

    const num = list.reduce<null | number>((prev, curr) => {
      if (prev === null || prev > curr) {
        return curr;
      }
      return prev;
    }, null) as number;

    return date.clone().add(num, 'minutes').format('YYYY-MM-DDTHH:mm:00');
  }

  async getComments(previewId: string) {
    const posts = await this.getPostsRecursively(previewId, false);
    const comments = await this._postRepository.getCommentsForPosts(
      posts.map((p) => p.id)
    );

    return comments.map((comment) => ({
      id: comment.id,
      postId: comment.postId,
      parentId: comment.parentId,
      content: comment.content,
      anchorStart: comment.anchorStart,
      anchorEnd: comment.anchorEnd,
      anchorQuote: comment.anchorQuote,
      resolvedAt: comment.resolvedAt,
      createdAt: comment.createdAt,
      name: comment.userId
        ? [comment.user?.name, comment.user?.lastName]
            .filter(Boolean)
            .join(' ')
            .trim() || null
        : comment.displayName,
    }));
  }

  async createPublicComment(
    previewId: string,
    body: CreatePublicCommentDto,
    userId: string | null,
    ip: string,
    orgId?: string
  ) {
    const posts = await this.getPostsRecursively(previewId, false, orgId);
    if (!posts.length) {
      throw new NotFoundException('Post not found');
    }

    let post = body.postId ? posts.find((p) => p.id === body.postId) : posts[0];
    if (!post) {
      throw new BadRequestException('Post does not belong to this preview');
    }

    if (!userId) {
      if (!body.displayName?.trim()) {
        throw new BadRequestException('Name is required');
      }
      await this.verifyRecaptcha(body.recaptchaToken, ip);
    }

    const hasStart = typeof body.anchorStart === 'number';
    const hasEnd = typeof body.anchorEnd === 'number';
    if (hasStart !== hasEnd) {
      throw new BadRequestException('Both anchor offsets are required');
    }

    if (body.parentId) {
      const parent = await this._postRepository.getCommentById(body.parentId);
      if (!parent || !posts.some((p) => p.id === parent.postId)) {
        throw new BadRequestException('Parent comment not found');
      }
      if (parent.parentId) {
        throw new BadRequestException(
          'Replies can only be added to a root comment'
        );
      }
      if (hasStart || body.anchorQuote) {
        throw new BadRequestException('Replies cannot be anchored');
      }
      post = posts.find((p) => p.id === parent.postId)!;
    }

    if (hasStart) {
      const plainText = postContentPlainText(post.content);
      if (
        body.anchorStart! < 0 ||
        body.anchorStart! >= body.anchorEnd! ||
        body.anchorEnd! > plainText.length
      ) {
        throw new BadRequestException('Anchor is out of range');
      }
      if (
        body.anchorQuote !== plainText.slice(body.anchorStart!, body.anchorEnd!)
      ) {
        throw new BadRequestException('Anchor does not match the post text');
      }
    }

    return this._postRepository.createComment(
      post.organizationId,
      userId,
      post.id,
      body.content,
      {
        displayName: userId ? undefined : body.displayName!.trim(),
        parentId: body.parentId,
        anchorStart: hasStart ? body.anchorStart : undefined,
        anchorEnd: hasStart ? body.anchorEnd : undefined,
        anchorQuote: hasStart ? body.anchorQuote : undefined,
      }
    );
  }

  private async verifyRecaptcha(token: string | undefined, ip: string) {
    if (!process.env.RECAPTCHA_SECRET_KEY) {
      return;
    }

    if (!token) {
      throw new BadRequestException('Captcha verification failed');
    }

    const result = await (
      await fetch('https://www.google.com/recaptcha/api/siteverify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          secret: process.env.RECAPTCHA_SECRET_KEY,
          response: token,
          remoteip: ip,
        }),
      })
    ).json();

    if (!result?.success) {
      throw new BadRequestException('Captcha verification failed');
    }
  }

  async resolveComment(orgId: string, commentId: string, resolved: boolean) {
    const comment = await this._postRepository.getCommentById(commentId);
    if (!comment || comment.post.organizationId !== orgId) {
      throw new NotFoundException('Comment not found');
    }
    if (comment.parentId) {
      throw new BadRequestException('Only root comments can be resolved');
    }

    return this._postRepository.setCommentResolved(
      commentId,
      resolved ? new Date() : null
    );
  }

  // A comment anchored to a span of text keeps its quote but loses the
  // highlight once the span no longer reads the same on the new content.
  async detachStaleAnchors(posts: { id: string; content: string }[]) {
    for (const post of posts) {
      const anchored = await this._postRepository.getAnchoredCommentsForPost(
        post.id
      );
      if (!anchored.length) {
        continue;
      }

      const plainText = postContentPlainText(post.content);
      const stale = anchored
        .filter(
          (c) => c.anchorQuote !== plainText.slice(c.anchorStart!, c.anchorEnd!)
        )
        .map((c) => c.id);

      if (stale.length) {
        await this._postRepository.detachAnchorsForPost(post.id, stale);
      }
    }
  }

  getOrganizationComments(orgId: string) {
    return this._postRepository.getOrganizationComments(orgId);
  }

  getTags(orgId: string) {
    return this._postRepository.getTags(orgId);
  }

  createTag(orgId: string, body: CreateTagDto) {
    return this._postRepository.createTag(orgId, body);
  }

  editTag(id: string, orgId: string, body: CreateTagDto) {
    return this._postRepository.editTag(id, orgId, body);
  }

  deleteTag(id: string, orgId: string) {
    return this._postRepository.deleteTag(id, orgId);
  }
}
