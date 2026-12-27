import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpException,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Query,
  Req,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { streamUploadOptions } from '@gitroom/nestjs-libraries/upload/multer.stream.engine';
import { Request, Response } from 'express';
import { omit } from 'lodash';
import { ApiTags } from '@nestjs/swagger';
import { GetOrgFromRequest } from '@gitroom/nestjs-libraries/user/org.from.request';
import { GetIncludeDeletedFromRequest } from '@gitroom/nestjs-libraries/user/include.deleted.from.request';
import { GetOAuthUserIdFromRequest } from '@gitroom/nestjs-libraries/user/oauth.user.id.from.request';
import { Organization } from '@prisma/client';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import { CheckPolicies } from '@gitroom/backend/services/auth/permissions/permissions.ability';
import { PostsService } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.service';
import { FileInterceptor } from '@nestjs/platform-express';
import { MediaService } from '@gitroom/nestjs-libraries/database/prisma/media/media.service';
import { GetPostsDto } from '@gitroom/nestjs-libraries/dtos/posts/get.posts.dto';
import { ChangePostStatusDto } from '@gitroom/nestjs-libraries/dtos/posts/change.post.status.dto';
import { UpdatePostSettingsDto } from '@gitroom/nestjs-libraries/dtos/posts/update.post.settings.dto';
import { UpdatePostAttachmentsDto } from '@gitroom/nestjs-libraries/dtos/posts/update.post.attachments.dto';
import { UploadCaptionsDto } from '@gitroom/nestjs-libraries/dtos/posts/upload.captions.dto';
import { CaptionTextsDto } from '@gitroom/nestjs-libraries/dtos/posts/caption.texts.dto';
import {
  AddVideoLanguageDto,
  TranslateVideoDto,
  VideoCaptionsDto,
} from '@gitroom/nestjs-libraries/dtos/posts/video.languages.dto';
import { SetsDto } from '@gitroom/nestjs-libraries/dtos/sets/sets.dto';
import { SetsService } from '@gitroom/nestjs-libraries/database/prisma/sets/sets.service';
import { UpdatePostDateDto } from '@gitroom/nestjs-libraries/dtos/posts/update.post.date.dto';
import {
  AuthorizationActions,
  Sections,
} from '@gitroom/backend/services/auth/permissions/permission.exception.class';
import { VideoDto } from '@gitroom/nestjs-libraries/dtos/videos/video.dto';
import { VideoFunctionDto } from '@gitroom/nestjs-libraries/dtos/videos/video.function.dto';
import { UploadDto } from '@gitroom/nestjs-libraries/dtos/media/upload.dto';
import {
  ChunkedUploadDto,
  ChunkedUploadPartDto,
  CompleteChunkedUploadDto,
} from '@gitroom/nestjs-libraries/dtos/media/chunked.upload.dto';
import { GetMediaDto } from '@gitroom/nestjs-libraries/dtos/media/get.media.dto';
import {
  MediaCleanupDto,
  MediaCleanupPreviewDto,
} from '@gitroom/nestjs-libraries/dtos/media/media.cleanup.dto';
import { ClippingDto } from '@gitroom/nestjs-libraries/dtos/clipping/clipping.dto';
import { ConnectLinkDto } from '@gitroom/nestjs-libraries/dtos/integrations/connect.link.dto';
import {
  VideoCoverDto,
  VideoCoverParamsDto,
} from '@gitroom/nestjs-libraries/dtos/integrations/video.cover.dto';
import { ClippingService } from '@gitroom/nestjs-libraries/database/prisma/clipping/clipping.service';
import { NotificationService } from '@gitroom/nestjs-libraries/database/prisma/notifications/notification.service';
import { GetNotificationsDto } from '@gitroom/nestjs-libraries/dtos/notifications/get.notifications.dto';
import { ChatNotificationsService } from '@gitroom/nestjs-libraries/database/prisma/notifications/chat-notifications.service';
import { ChatNotificationsDto } from '@gitroom/nestjs-libraries/dtos/settings/chat.notifications.dto';
import { WebhooksService } from '@gitroom/nestjs-libraries/database/prisma/webhooks/webhooks.service';
import {
  OnlyURL,
  UpdateDto,
  WebhooksDto,
} from '@gitroom/nestjs-libraries/dtos/webhooks/webhooks.dto';
import { AiSettingsService } from '@gitroom/nestjs-libraries/database/prisma/ai-settings/ai-settings.service';
import { AiTextsService } from '@gitroom/nestjs-libraries/chat/ai.texts.service';
import * as Sentry from '@sentry/nestjs';
import {
  socialIntegrationList,
  IntegrationManager,
} from '@gitroom/nestjs-libraries/integrations/integration.manager';
import { getValidationSchemas } from '@gitroom/nestjs-libraries/chat/validation.schemas.helper';
import { RefreshIntegrationService } from '@gitroom/nestjs-libraries/integrations/refresh.integration.service';
import { RefreshToken } from '@gitroom/nestjs-libraries/integrations/social.abstract';
import { PostValidationException } from '@gitroom/backend/api/routes/posts.validation.exception';
import { UsersService } from '@gitroom/nestjs-libraries/database/prisma/users/users.service';
import { SuperAdminGuard } from '@gitroom/backend/services/auth/super.admin.guard';
import { timer } from '@gitroom/helpers/utils/timer';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import { AdminStatsService } from '@gitroom/nestjs-libraries/database/prisma/admin-stats/admin-stats.service';
import { OrganizationService } from '@gitroom/nestjs-libraries/database/prisma/organizations/organization.service';
import { GetOrgActivityDto } from '@gitroom/nestjs-libraries/dtos/analytics/get.org.activity.dto';
import { ChannelVideosDto } from '@gitroom/nestjs-libraries/dtos/analytics/channel.videos.dto';
import {
  BestTimesDto,
  ComparePostsDto,
} from '@gitroom/nestjs-libraries/dtos/analytics/post.metrics.dto';
import {
  DraftRepliesDto,
  GetCommentsDto,
  HideCommentDto,
  ReplyToCommentDto,
} from '@gitroom/nestjs-libraries/dtos/comments/channel.comments.dto';
import { PostMetricsService } from '@gitroom/nestjs-libraries/database/prisma/post-metrics/post-metrics.service';
import { ResetCreditsDto } from '@gitroom/nestjs-libraries/dtos/billing/reset.credits.dto';
import { SubscriptionService } from '@gitroom/nestjs-libraries/database/prisma/subscriptions/subscription.service';
import dayjs from 'dayjs';

@ApiTags('Public API')
@Controller('/public/v1')
export class PublicIntegrationsController {
  constructor(
    private _integrationService: IntegrationService,
    private _postsService: PostsService,
    private _mediaService: MediaService,
    private _notificationService: NotificationService,
    private _integrationManager: IntegrationManager,
    private _refreshIntegrationService: RefreshIntegrationService,
    private _usersService: UsersService,
    private _adminStatsService: AdminStatsService,
    private _organizationService: OrganizationService,
    private _clippingService: ClippingService,
    private _subscriptionService: SubscriptionService,
    private _setsService: SetsService,
    private _postMetricsService: PostMetricsService,
    private _chatNotificationsService: ChatNotificationsService,
    private _aiSettingsService: AiSettingsService,
    private _aiTextsService: AiTextsService,
    private _webhooksService: WebhooksService
  ) {}

  @Post('/upload')
  @UseInterceptors(FileInterceptor('file', streamUploadOptions()))
  async uploadSimple(
    @GetOrgFromRequest() org: Organization,
    @UploadedFile('file') file: Express.Multer.File,
    @Body('adjust') adjust: string = 'false'
  ) {
    Sentry.metrics.count('public_api-request', 1);
    if (!file) {
      throw new HttpException({ msg: 'No file provided' }, 400);
    }

    if (adjust === 'true') {
      return this._mediaService.saveUploadedFile(
        org.id,
        file.filename,
        file.path
      );
    }

    return this._mediaService.saveFile(org.id, file.filename, file.path);
  }

  @Post('/upload/chunked')
  createChunkedUpload(
    @GetOrgFromRequest() org: Organization,
    @Body() body: ChunkedUploadDto
  ) {
    Sentry.metrics.count('public_api-request', 1);
    return this._mediaService.createChunkedUpload(org.id, body);
  }

  @Get('/upload/chunked/:id')
  getChunkedUpload(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string
  ) {
    Sentry.metrics.count('public_api-request', 1);
    return this._mediaService.chunkedUploadStatus(org.id, id);
  }

  @Put('/upload/chunked/:id/:part')
  async uploadChunk(
    @GetOrgFromRequest() org: Organization,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Param('id') id: string,
    @Param('part', ParseIntPipe) part: number,
    @Query() query: ChunkedUploadPartDto
  ) {
    Sentry.metrics.count('public_api-request', 1);
    const stored = await this._mediaService.uploadChunk(
      org.id,
      id,
      part,
      query.sha256,
      req
    );
    res.setHeader('ETag', `"${stored.sha256}"`);
    return stored;
  }

  @Post('/upload/chunked/:id/complete')
  async completeChunkedUpload(
    @GetOrgFromRequest() org: Organization,
    @Res({ passthrough: true }) res: Response,
    @Param('id') id: string,
    @Body() body: CompleteChunkedUploadDto
  ) {
    Sentry.metrics.count('public_api-request', 1);
    const media = await this._mediaService.completeChunkedUpload(
      org.id,
      id,
      body.sha256
    );
    if (!media) {
      res.status(202);
      return { status: 'verifying' };
    }
    return media;
  }

  @Delete('/upload/chunked/:id')
  async abortChunkedUpload(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string
  ) {
    Sentry.metrics.count('public_api-request', 1);
    await this._mediaService.abortChunkedUpload(org.id, id);
    return { success: true };
  }

  @Post('/upload-from-url')
  async uploadsFromUrl(
    @GetOrgFromRequest() org: Organization,
    @Body() body: UploadDto
  ) {
    Sentry.metrics.count('public_api-request', 1);
    try {
      return await this._mediaService.uploadFromUrl(
        org.id,
        body.url,
        body.adjust
      );
    } catch (err) {
      // Validation failures keep this route's { msg } error shape
      if (err instanceof BadRequestException) {
        throw new HttpException({ msg: err.message }, 400);
      }
      throw err;
    }
  }

  @Get('/find-slot/:id')
  async findSlotIntegration(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id?: string
  ) {
    Sentry.metrics.count('public_api-request', 1);
    return { date: await this._postsService.findFreeDateTime(org.id, id) };
  }

  @Get('/posts')
  async getPosts(
    @GetOrgFromRequest() org: Organization,
    @Query() query: GetPostsDto
  ) {
    Sentry.metrics.count('public_api-request', 1);
    return this._postsService.getPostsPage(org.id, query, 100);
  }

  @Post('/posts')
  @CheckPolicies([AuthorizationActions.Create, Sections.POSTS_PER_MONTH])
  async createPost(
    @GetOrgFromRequest() org: Organization,
    @Body() rawBody: any,
    @Res({ passthrough: true }) res: Response,
    @Headers('idempotency-key') idempotencyKey?: string
  ) {
    Sentry.metrics.count('public_api-request', 1);
    if (idempotencyKey === undefined) {
      return this.savePost(org, rawBody);
    }

    const { posts, replayed } = await this._postsService.createPostOnce(
      org.id,
      idempotencyKey,
      rawBody,
      (batchId) => this.savePost(org, rawBody, batchId),
      async () => (await this.withSet(org, rawBody)).tags
    );
    if (replayed) {
      res.header('Idempotent-Replayed', 'true');
    }
    return posts;
  }

  private async withSet(org: Organization, request: any) {
    return request?.setId === undefined
      ? request
      : this._setsService.applySet(org.id, request);
  }

  private async savePost(org: Organization, request: any, batchId?: string) {
    const rawBody = await this.withSet(org, request);
    const body = await this._postsService.mapTypeToPost(
      {
        ...rawBody,
        // a date per channel is a dashboard feature, the public API keeps one
        // date for the whole request. Automations are not part of the public
        // API yet.
        posts: Array.isArray(rawBody?.posts)
          ? rawBody.posts.map((post: any) => omit(post, 'date', 'automationId'))
          : rawBody?.posts,
      },
      org.id,
      rawBody?.type === 'draft' || true
    );
    body.type = rawBody.type;

    if (
      process.env.RESTRICT_UPLOAD_DOMAINS &&
      body.posts.some((p) =>
        p.value.some((a) =>
          a.image.some(
            (i) => i.path.indexOf(process.env.RESTRICT_UPLOAD_DOMAINS) === -1
          )
        )
      )
    ) {
      throw new HttpException(
        {
          msg: `All media must be uploaded through our upload API route and contain the domain: ${process.env.RESTRICT_UPLOAD_DOMAINS}`,
        },
        400
      );
    }

    // Server-side validation — same rules as the dashboard, surfaced as a
    // readable 400 (see PostValidationExceptionFilter).
    const validation = await this._postsService.validatePosts(
      org.id,
      body.posts
    );

    const fail = (item: (typeof validation)[number], error: string) => {
      throw new PostValidationException({
        provider: item.identifier,
        name: item.name,
        error,
      });
    };

    for (const item of validation) {
      if (item.emptyContent) {
        fail(
          item,
          'Your post should have at least one character or one image.'
        );
      }
    }

    if (body.type !== 'draft') {
      for (const item of validation) {
        if (!item.valid) {
          fail(item, item.settingsError || 'Please fix your settings');
        }
        if (item.errors !== true) {
          fail(item, item.errors as string);
        }
        if (item.tooLong) {
          fail(item, 'post is too long, please fix it');
        }
      }
    }

    const allowedCreationMethods = ['CLI', 'API'] as const;
    const creationMethod = allowedCreationMethods.includes(
      rawBody.creationMethod
    )
      ? (rawBody.creationMethod as 'CLI' | 'API')
      : 'API';

    return this._postsService.createPost(
      org.id,
      body,
      creationMethod,
      false,
      batchId
    );
  }

  @Delete('/posts/:id')
  async deletePost(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string
  ) {
    Sentry.metrics.count('public_api-request', 1);
    const getPostById = await this._postsService.getPost(org.id, id);
    return this._postsService.deletePost(org.id, getPostById.group);
  }

  @Delete('/posts/group/:group')
  deletePostByGroup(
    @GetOrgFromRequest() org: Organization,
    @Param('group') group: string
  ) {
    Sentry.metrics.count('public_api-request', 1);
    return this._postsService.deletePost(org.id, group);
  }

  @Post('/posts/:id/captions')
  uploadCaptions(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string,
    @Body() body: UploadCaptionsDto
  ) {
    Sentry.metrics.count('public_api-request', 1);
    return this._postsService.uploadCaptions(org.id, id, body);
  }

  @Get('/posts/:id/captions')
  async getVideoCaptions(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string,
    @Query() query: VideoCaptionsDto
  ) {
    Sentry.metrics.count('public_api-request', 1);
    return this._postsService.videoCaptions(org.id, id, query.language);
  }

  @Get('/posts/:id/languages')
  async getVideoLanguages(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string
  ) {
    Sentry.metrics.count('public_api-request', 1);
    return this._postsService.videoLanguages(org.id, id);
  }

  @Post('/posts/:id/languages')
  async addVideoLanguage(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string,
    @Body() body: AddVideoLanguageDto
  ) {
    Sentry.metrics.count('public_api-request', 1);
    return this._postsService.addVideoLanguage(org.id, id, body);
  }

  @Post('/posts/translate')
  @CheckPolicies([AuthorizationActions.Create, Sections.AI])
  async translateVideo(
    @GetOrgFromRequest() org: Organization,
    @Body() body: TranslateVideoDto
  ) {
    Sentry.metrics.count('public_api-request', 1);
    return this._aiTextsService.translate(org.id, body);
  }

  @Post('/posts/caption-texts')
  @CheckPolicies([AuthorizationActions.Create, Sections.AI])
  async suggestTexts(
    @GetOrgFromRequest() org: Organization,
    @Body() body: CaptionTextsDto
  ) {
    Sentry.metrics.count('public_api-request', 1);
    return this._aiTextsService.suggestTexts(org.id, body);
  }

  @Get('/is-connected')
  async getActiveIntegrations(@GetOrgFromRequest() org: Organization) {
    Sentry.metrics.count('public_api-request', 1);
    return { connected: true };
  }

  @Get('/media')
  async getMedia(
    @GetOrgFromRequest() org: Organization,
    @Query() query: GetMediaDto
  ) {
    Sentry.metrics.count('public_api-request', 1);
    const { pages, results } = await this._mediaService.getMedia(
      org.id,
      query.page,
      query.search
    );

    return {
      pages,
      results: results.map((p) => ({
        id: p.id,
        name: p.name,
        originalName: p.originalName,
        path: p.path,
        createdAt: p.createdAt,
      })),
    };
  }

  @Get('/media/:id/status')
  async getMediaStatus(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string
  ) {
    Sentry.metrics.count('public_api-request', 1);
    return this._mediaService.getMediaUploadStatus(org.id, id);
  }

  @Get('/media/cleanup')
  getCleanup(@GetOrgFromRequest() org: Organization) {
    Sentry.metrics.count('public_api-request', 1);
    return this._mediaService.getCleanup(org.id);
  }

  @Get('/media/cleanup/preview')
  previewCleanup(
    @GetOrgFromRequest() org: Organization,
    @Query() query: MediaCleanupPreviewDto
  ) {
    Sentry.metrics.count('public_api-request', 1);
    return this._mediaService.previewCleanup(org.id, query.days);
  }

  @Put('/media/cleanup')
  @CheckPolicies([AuthorizationActions.Create, Sections.ADMIN])
  saveCleanup(
    @GetOrgFromRequest() org: Organization,
    @Body() body: MediaCleanupDto
  ) {
    Sentry.metrics.count('public_api-request', 1);
    return this._mediaService.saveCleanup(org.id, body);
  }

  // `user` is only known for OAuth app tokens; an API key belongs to the
  // whole organization
  @Get('/me')
  async getMe(
    @GetOrgFromRequest() org: Organization,
    @GetOAuthUserIdFromRequest() userId?: string
  ) {
    Sentry.metrics.count('public_api-request', 1);
    const user = userId ? await this._usersService.getPersonal(userId) : null;

    return {
      organization: { id: org.id, name: org.name },
      user: user
        ? { id: user.id, name: user.name, picture: user.picture?.path || null }
        : null,
    };
  }

  @Get('/groups')
  async listGroups(@GetOrgFromRequest() org: Organization) {
    Sentry.metrics.count('public_api-request', 1);
    return (await this._integrationService.customers(org.id)).map(
      (customer) => ({
        id: customer.id,
        name: customer.name,
      })
    );
  }

  @Get('/sets')
  listSets(@GetOrgFromRequest() org: Organization) {
    Sentry.metrics.count('public_api-request', 1);
    return this._setsService.getSets(org.id);
  }

  @Post('/sets')
  saveSet(@GetOrgFromRequest() org: Organization, @Body() body: SetsDto) {
    Sentry.metrics.count('public_api-request', 1);
    return this._setsService.createSet(org.id, body);
  }

  @Delete('/sets/:id')
  deleteSet(@GetOrgFromRequest() org: Organization, @Param('id') id: string) {
    Sentry.metrics.count('public_api-request', 1);
    return this._setsService.deleteSet(org.id, id);
  }

  @Get('/integrations')
  async listIntegration(
    @GetOrgFromRequest() org: Organization,
    @Query('group') group?: string
  ) {
    Sentry.metrics.count('public_api-request', 1);
    return (await this._integrationService.getIntegrationsList(org.id))
      .filter((integration) => !group || integration.customer?.id === group)
      .map((integration) => {
        const findIntegration = this._integrationManager.getSocialIntegration(
          integration.providerIdentifier
        );
        return {
          id: integration.id,
          name: integration.customName || integration.name,
          identifier: integration.providerIdentifier,
          picture: integration.picture,
          disabled: integration.disabled,
          profile: integration.profile,
          reconnectSuggested:
            this._integrationService.reconnectSuggested(integration),
          customer: integration.customer
            ? {
                id: integration.customer.id,
                name: integration.customer.name,
              }
            : undefined,
          uploadCaptions: !!findIntegration?.uploadCaptions,
          videoLanguages: !!findIntegration?.addVideoLanguage,
          channelVideos: !!findIntegration?.channelVideos,
          viewerCountries: !!findIntegration?.viewerCountries,
          viewerSources: !!findIntegration?.viewerSources,
          comments: !!findIntegration?.channelComments,
          videoCover: !!findIntegration?.changeVideoCover,
        };
      });
  }

  @Get('/social/:integration')
  @CheckPolicies([AuthorizationActions.Create, Sections.CHANNEL])
  async getIntegrationUrl(
    @Param('integration') integration: string,
    @Query('refresh') refresh: string,
    @GetOrgFromRequest() org: Organization
  ) {
    Sentry.metrics.count('public_api-request', 1);
    if (
      !this._integrationManager
        .getAllowedSocialsIntegrations()
        .includes(integration)
    ) {
      throw new HttpException({ msg: 'Integration not allowed' }, 400);
    }

    // A provider migrated via MIGRATE_PROVIDERS reconnects through its target
    // provider's OAuth: the callback lands on the target and the channel is
    // migrated in place (see migrateIntegration).
    const migrateTo = refresh
      ? this._integrationManager.getMigrationTarget(integration)
      : undefined;

    const integrationProvider = this._integrationManager.getSocialIntegration(
      migrateTo || integration
    );

    if (integrationProvider.externalUrl) {
      throw new HttpException(
        {
          msg: 'This integration requires an external URL and is not supported via the public API',
        },
        400
      );
    }

    try {
      const { codeVerifier, state, url } =
        await integrationProvider.generateAuthUrl();

      if (refresh) {
        // The callback matches the channel by its provider account id, while
        // API callers only know the integration id.
        const existing = await this._integrationService.getIntegrationById(
          org.id,
          refresh
        );
        await ioRedis.set(
          `refresh:${state}`,
          existing?.internalId || refresh,
          'EX',
          3600
        );
      }

      await ioRedis.set(`organization:${state}`, org.id, 'EX', 3600);
      await ioRedis.set(`login:${state}`, codeVerifier, 'EX', 3600);
      await ioRedis.set(
        `provider:${state}`,
        integrationProvider.identifier,
        'EX',
        3600
      );

      return { url };
    } catch (err) {
      throw new HttpException({ msg: 'Failed to generate auth URL' }, 500);
    }
  }

  // Unlike /social/:integration, the URL is a Postiz page: the person reads
  // what connecting the channel means before they are sent to the platform.
  // The channel limit is checked again when they continue from that page
  @Post('/integrations/connect')
  @CheckPolicies([AuthorizationActions.Create, Sections.CHANNEL])
  async createConnectLink(
    @GetOrgFromRequest() org: Organization,
    @Body() body: ConnectLinkDto
  ) {
    Sentry.metrics.count('public_api-request', 1);
    try {
      return await this._integrationService.createConnectLink(
        org.id,
        body.integration,
        body.redirectUrl,
        body.allowMultiple
      );
    } catch (err) {
      // Refused integrations keep this route's { msg } error shape
      if (err instanceof HttpException) {
        throw new HttpException({ msg: err.message }, err.getStatus());
      }
      throw err;
    }
  }

  @Get('/users')
  @UseGuards(SuperAdminGuard)
  async listUsers(
    @GetOrgFromRequest() org: Organization,
    @Query('name') name: string
  ) {
    Sentry.metrics.count('public_api-request', 1);
    const term = name?.trim();

    if (!term) {
      throw new HttpException({ msg: 'A search term is required' }, 400);
    }

    return this._usersService.getImpersonateUser(term);
  }

  @Get('/debug/posts/:id')
  @UseGuards(SuperAdminGuard)
  async getPostTimeline(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string
  ) {
    Sentry.metrics.count('public_api-request', 1);
    const timeline = await this._postsService.getPostTimeline(id, org.id);

    if (!timeline) {
      throw new HttpException({ msg: 'Post not found' }, 404);
    }

    return timeline;
  }

  @Get('/debug/account')
  @UseGuards(SuperAdminGuard)
  async getAccountOverview(@GetOrgFromRequest() org: Organization) {
    Sentry.metrics.count('public_api-request', 1);
    const account = await this._organizationService.getAccountOverview(org.id);

    if (!account) {
      throw new HttpException({ msg: 'Organization not found' }, 404);
    }

    return account;
  }

  @Get('/debug/channels')
  @UseGuards(SuperAdminGuard)
  async getChannelHealth(
    @GetOrgFromRequest() org: Organization,
    @GetIncludeDeletedFromRequest() includeDeleted: boolean
  ) {
    Sentry.metrics.count('public_api-request', 1);
    return this._integrationService.getChannelHealth(org.id, includeDeleted);
  }

  @Get('/debug/activity')
  @UseGuards(SuperAdminGuard)
  async getOrgActivity(
    @GetOrgFromRequest() org: Organization,
    @GetIncludeDeletedFromRequest() includeDeleted: boolean,
    @Query() query: GetOrgActivityDto
  ) {
    Sentry.metrics.count('public_api-request', 1);

    const from = query.from ? dayjs(query.from) : dayjs().subtract(30, 'day');
    const to = query.to ? dayjs(query.to) : dayjs();

    return this._adminStatsService.getOrgActivity({
      organizationId: org.id,
      from: from.startOf('day').toDate(),
      to: to.endOf('day').toDate(),
      includeDeleted,
    });
  }

  @Post('/credits/reset')
  @UseGuards(SuperAdminGuard)
  async resetCredits(
    @GetOrgFromRequest() org: Organization,
    @Body() body: ResetCreditsDto
  ) {
    Sentry.metrics.count('public_api-request', 1);
    const reset = await this._subscriptionService.resetCredits(
      org.id,
      body.type
    );

    if (!reset) {
      throw new HttpException({ msg: 'No subscription found' }, 404);
    }

    return reset;
  }

  @Get('/notifications')
  async getNotifications(
    @GetOrgFromRequest() org: Organization,
    @Query() query: GetNotificationsDto
  ) {
    Sentry.metrics.count('public_api-request', 1);
    return this._notificationService.getNotificationsPaginated(
      org.id,
      query.page ?? 0
    );
  }

  @Get('/notifications/settings')
  getChatNotifications(@GetOrgFromRequest() org: Organization) {
    Sentry.metrics.count('public_api-request', 1);
    return this._chatNotificationsService.get(org.id);
  }

  @Put('/notifications/settings')
  @CheckPolicies([AuthorizationActions.Create, Sections.ADMIN])
  saveChatNotifications(
    @GetOrgFromRequest() org: Organization,
    @Body() body: ChatNotificationsDto
  ) {
    Sentry.metrics.count('public_api-request', 1);
    return this._chatNotificationsService.save(org.id, body);
  }

  @Post('/notifications/test')
  @CheckPolicies([AuthorizationActions.Create, Sections.ADMIN])
  testChatNotifications(@GetOrgFromRequest() org: Organization) {
    Sentry.metrics.count('public_api-request', 1);
    return this._chatNotificationsService.test(org.id);
  }

  @Get('/webhooks')
  async getWebhooks(@GetOrgFromRequest() org: Organization) {
    Sentry.metrics.count('public_api-request', 1);
    return this._webhooksService.getWebhooks(org.id);
  }

  @Post('/webhooks')
  @CheckPolicies([AuthorizationActions.Create, Sections.WEBHOOKS])
  async createAWebhook(
    @GetOrgFromRequest() org: Organization,
    @Body() body: WebhooksDto
  ) {
    Sentry.metrics.count('public_api-request', 1);
    return this._webhooksService.createWebhook(org.id, body);
  }

  @Put('/webhooks')
  async updateWebhook(
    @GetOrgFromRequest() org: Organization,
    @Body() body: UpdateDto
  ) {
    Sentry.metrics.count('public_api-request', 1);
    return this._webhooksService.updateWebhook(org.id, body);
  }

  @Delete('/webhooks/:id')
  async deleteWebhook(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string
  ) {
    Sentry.metrics.count('public_api-request', 1);
    return this._webhooksService.deleteWebhook(org.id, id);
  }

  @Post('/webhooks/:id/secret')
  async createSecret(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string
  ) {
    Sentry.metrics.count('public_api-request', 1);
    return this._webhooksService.createSecret(org.id, id);
  }

  @Post('/webhooks/send')
  async sendWebhook(
    @GetOrgFromRequest() org: Organization,
    @Body() body: any,
    @Query() query: OnlyURL
  ) {
    Sentry.metrics.count('public_api-request', 1);
    try {
      await this._webhooksService.sendTest(org.id, query, body);
      return { send: true };
    } catch (err) {
      return { send: false };
    }
  }

  // Only to look at: with the key of the API a tool could raise the limit that
  // is there to stop it
  @Get('/settings/ai')
  getAiSettings(@GetOrgFromRequest() org: Organization) {
    Sentry.metrics.count('public_api-request', 1);
    return this._aiSettingsService.get(org.id);
  }

  @Post('/generate-video')
  generateVideo(
    @GetOrgFromRequest() org: Organization,
    @Body() body: VideoDto
  ) {
    Sentry.metrics.count('public_api-request', 1);
    return this._mediaService.generateVideo(org, body);
  }

  @Post('/video/function')
  videoFunction(@Body() body: VideoFunctionDto) {
    Sentry.metrics.count('public_api-request', 1);
    return this._mediaService.videoFunction(
      body.identifier,
      body.functionName,
      body.params
    );
  }

  @Post('/clipping')
  startClipping(
    @GetOrgFromRequest() org: Organization,
    @Body() body: ClippingDto
  ) {
    Sentry.metrics.count('public_api-request', 1);
    return this._clippingService.startClipping(org, body);
  }

  @Get('/clipping')
  getClippings(
    @GetOrgFromRequest() org: Organization,
    @Query('page') page: number
  ) {
    Sentry.metrics.count('public_api-request', 1);
    return this._clippingService.getClippings(org.id, page);
  }

  @Get('/clipping/:id')
  getClipping(@GetOrgFromRequest() org: Organization, @Param('id') id: string) {
    Sentry.metrics.count('public_api-request', 1);
    return this._clippingService.getClipping(org.id, id);
  }

  @Delete('/integrations/:id')
  async deleteChannel(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string
  ) {
    Sentry.metrics.count('public_api-request', 1);
    const isTherePosts = await this._integrationService.getPostsForChannel(
      org.id,
      id
    );
    if (isTherePosts.length) {
      for (const post of isTherePosts) {
        this._postsService.deletePost(org.id, post.group).catch(() => {});
      }
    }

    return this._integrationService.deleteChannel(org.id, id);
  }

  @Post('/integrations/:id/videos/:videoId/cover')
  async changeVideoCover(
    @GetOrgFromRequest() org: Organization,
    @Param() { id, videoId }: VideoCoverParamsDto,
    @Body() body: VideoCoverDto
  ) {
    Sentry.metrics.count('public_api-request', 1);
    const media = await this._mediaService.getMediaByPath(org.id, body.path);
    if (!media) {
      throw new HttpException(
        {
          code: 'media_not_found',
          message: 'The image is not in your media library, upload it first',
        },
        404
      );
    }

    return this._integrationService.changeVideoCover(
      org.id,
      id,
      videoId,
      media.path
    );
  }

  @Get('/integration-settings/:id')
  async getIntegrationSettings(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string
  ) {
    Sentry.metrics.count('public_api-request', 1);
    const loadIntegration = await this._integrationService.getIntegrationById(
      org.id,
      id
    );

    if (!loadIntegration) {
      throw new HttpException({ msg: 'Integration not found' }, 404);
    }

    const verified =
      JSON.parse(loadIntegration.additionalSettings || '[]')?.find(
        (p: any) => p?.title === 'Verified'
      )?.value || false;

    const integration = socialIntegrationList.find(
      (p) => p.identifier === loadIntegration.providerIdentifier
    )!;

    if (!integration) {
      return {
        output: { rules: '', maxLength: 0, settings: {}, tools: [] as any[] },
      };
    }

    const maxLength = integration.maxLength(verified);
    const schemas = !integration.dto
      ? false
      : getValidationSchemas()[integration.dto.name];
    const tools = this._integrationManager.getAllTools();
    const rules = this._integrationManager.getAllRulesDescription();

    return {
      output: {
        rules: rules[integration.identifier],
        maxLength,
        settings: !schemas ? 'No additional settings required' : schemas,
        tools: tools[integration.identifier],
      },
    };
  }

  @Get('/posts/:id/missing')
  async getMissingContent(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string
  ) {
    Sentry.metrics.count('public_api-request', 1);
    return this._postsService.getMissingContent(org.id, id);
  }

  @Put('/posts/:id/settings')
  async updatePostSettings(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string,
    @Body() body: UpdatePostSettingsDto
  ) {
    Sentry.metrics.count('public_api-request', 1);
    return this._postsService.updatePostSettings(
      org.id,
      id,
      body.settings,
      'API'
    );
  }

  @Put('/posts/:id/attachments')
  async updatePostAttachments(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string,
    @Body() body: UpdatePostAttachmentsDto
  ) {
    Sentry.metrics.count('public_api-request', 1);
    return this._postsService.updatePostAttachments(
      org.id,
      id,
      body.attachments,
      'API'
    );
  }

  @Put('/posts/:id/date')
  async updatePostDate(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string,
    @Body() body: UpdatePostDateDto
  ) {
    Sentry.metrics.count('public_api-request', 1);
    return this._postsService.updatePostDate(
      org.id,
      id,
      body.date,
      body.timezone
    );
  }

  @Put('/posts/:id/status')
  async changePostStatus(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string,
    @Body() body: ChangePostStatusDto
  ) {
    Sentry.metrics.count('public_api-request', 1);
    return this._postsService.changePostStatus(org.id, id, body.status);
  }

  @Put('/posts/:id/release-id')
  async updateReleaseId(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string,
    @Body('releaseId') releaseId: string
  ) {
    Sentry.metrics.count('public_api-request', 1);
    // the batch only links the posts in the dashboard
    const { batchId, ...post } = await this._postsService.updateReleaseId(
      org.id,
      id,
      releaseId
    );
    return post;
  }

  @Get('/analytics/scorecard')
  async scorecard(
    @GetOrgFromRequest() org: Organization,
    @Query() query: ComparePostsDto
  ) {
    Sentry.metrics.count('public_api-request', 1);
    return this._postMetricsService.scorecard(org.id, query.hours || 168);
  }

  @Get('/analytics/:integration')
  async getAnalytics(
    @GetOrgFromRequest() org: Organization,
    @Param('integration') integration: string,
    @Query('date') date: string
  ) {
    Sentry.metrics.count('public_api-request', 1);
    return this._integrationService.checkAnalytics(org, integration, date);
  }

  @Get('/analytics/post/:postId')
  async getPostAnalytics(
    @GetOrgFromRequest() org: Organization,
    @Param('postId') postId: string,
    @Query('date') date: string
  ) {
    Sentry.metrics.count('public_api-request', 1);
    return this._postsService.checkPostAnalytics(org.id, postId, +date);
  }

  // Videos published outside Postiz too, with their counts, read from the
  // platform; 30 days unless asked otherwise
  @Get('/analytics/:integration/videos')
  async getChannelVideos(
    @GetOrgFromRequest() org: Organization,
    @Param('integration') integration: string,
    @Query() query: ChannelVideosDto
  ) {
    Sentry.metrics.count('public_api-request', 1);
    return this._integrationService.channelVideos(
      org.id,
      integration,
      query.days || 30
    );
  }

  @Get('/analytics/:integration/compare')
  async comparePosts(
    @GetOrgFromRequest() org: Organization,
    @Param('integration') integration: string,
    @Query() query: ComparePostsDto
  ) {
    Sentry.metrics.count('public_api-request', 1);
    return this._postMetricsService.compare(
      org.id,
      integration,
      query.hours || 24
    );
  }

  @Get('/analytics/:integration/best-times')
  async bestTimes(
    @GetOrgFromRequest() org: Organization,
    @Param('integration') integration: string,
    @Query() query: BestTimesDto
  ) {
    Sentry.metrics.count('public_api-request', 1);
    return this._postMetricsService.bestTimes(
      org.id,
      integration,
      query.timezone || 'UTC'
    );
  }

  @Get('/analytics/post/:postId/history')
  async postHistory(
    @GetOrgFromRequest() org: Organization,
    @Param('postId') postId: string
  ) {
    Sentry.metrics.count('public_api-request', 1);
    return this._postMetricsService.history(org.id, postId);
  }

  @Get('/analytics/post/:postId/moments')
  async postMoments(
    @GetOrgFromRequest() org: Organization,
    @Param('postId') postId: string
  ) {
    Sentry.metrics.count('public_api-request', 1);
    return this._postMetricsService.moments(org.id, postId);
  }

  @Get('/analytics/:integration/countries')
  async viewerCountries(
    @GetOrgFromRequest() org: Organization,
    @Param('integration') integration: string
  ) {
    Sentry.metrics.count('public_api-request', 1);
    return this._integrationService.viewerCountries(org.id, integration);
  }

  @Get('/analytics/:integration/sources')
  async viewerSources(
    @GetOrgFromRequest() org: Organization,
    @Param('integration') integration: string
  ) {
    Sentry.metrics.count('public_api-request', 1);
    return this._integrationService.viewerSources(org.id, integration);
  }

  @Get('/comments')
  getComments(
    @GetOrgFromRequest() org: Organization,
    @Query() query: GetCommentsDto
  ) {
    Sentry.metrics.count('public_api-request', 1);
    return this._integrationService.comments(org.id, query.integration);
  }

  // only writes the texts, they are sent with the route below
  @Post('/comments/drafts')
  @CheckPolicies([AuthorizationActions.Create, Sections.AI])
  draftReplies(
    @GetOrgFromRequest() org: Organization,
    @Body() body: DraftRepliesDto
  ) {
    Sentry.metrics.count('public_api-request', 1);
    return this._aiTextsService.draftReplies(org.id, body);
  }

  @Get('/comments/subjects')
  getSubjects(@GetOrgFromRequest() org: Organization) {
    Sentry.metrics.count('public_api-request', 1);
    return this._aiTextsService.lastSubjects(org.id);
  }

  @Post('/comments/subjects')
  @CheckPolicies([AuthorizationActions.Create, Sections.AI])
  collectSubjects(@GetOrgFromRequest() org: Organization) {
    Sentry.metrics.count('public_api-request', 1);
    return this._aiTextsService.collectSubjects(org.id);
  }

  @Post('/comments/:integration/reply')
  replyToComment(
    @GetOrgFromRequest() org: Organization,
    @Param('integration') integration: string,
    @Body() body: ReplyToCommentDto
  ) {
    Sentry.metrics.count('public_api-request', 1);
    return this._integrationService.replyToComment(
      org.id,
      integration,
      body.commentId,
      body.message,
      body.seen
    );
  }

  @Post('/comments/:integration/hide')
  hideComment(
    @GetOrgFromRequest() org: Organization,
    @Param('integration') integration: string,
    @Body() body: HideCommentDto
  ) {
    Sentry.metrics.count('public_api-request', 1);
    return this._integrationService.hideComment(
      org.id,
      integration,
      body.commentId,
      body.hidden
    );
  }

  @Post('/integration-trigger/:id')
  async triggerIntegrationTool(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string,
    @Body() body: { methodName: string; data: Record<string, string> }
  ) {
    Sentry.metrics.count('public_api-request', 1);
    const getIntegration = await this._integrationService.getIntegrationById(
      org.id,
      id
    );

    if (!getIntegration) {
      throw new HttpException({ msg: 'Integration not found' }, 404);
    }

    const integrationProvider = socialIntegrationList.find(
      (p) => p.identifier === getIntegration.providerIdentifier
    )!;

    if (!integrationProvider) {
      throw new HttpException({ msg: 'Integration provider not found' }, 404);
    }

    const tools = this._integrationManager.getAllTools();
    if (
      // @ts-ignore
      !tools[integrationProvider.identifier]?.some(
        (p: any) => p.methodName === body.methodName
      ) ||
      // @ts-ignore
      !integrationProvider[body.methodName]
    ) {
      throw new HttpException({ msg: 'Tool not found' }, 404);
    }

    while (true) {
      try {
        // @ts-ignore
        const result = await integrationProvider[body.methodName](
          getIntegration.token,
          body.data || {},
          getIntegration.internalId,
          getIntegration
        );

        return { output: result };
      } catch (err) {
        if (err instanceof RefreshToken) {
          const data = await this._refreshIntegrationService.refresh(
            getIntegration
          );

          if (!data) {
            await this._integrationService.disconnectChannel(
              org.id,
              getIntegration
            );
            throw new HttpException(
              { msg: 'Channel disconnected due to expired token' },
              401
            );
          }

          const { accessToken } = data;

          if (accessToken) {
            getIntegration.token = accessToken;

            if (integrationProvider.refreshWait) {
              await timer(10000);
            }

            continue;
          }
        }
        throw new HttpException({ msg: 'Unexpected error' }, 500);
      }
    }
  }
}
