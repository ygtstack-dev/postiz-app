import 'reflect-metadata';
import { INestApplication, Module, ValidationPipe } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { PublicApiModule } from '@gitroom/backend/public-api/public.api.module';
import { PublicIntegrationsController } from '@gitroom/backend/public-api/routes/v1/public.integrations.controller';
import { PublicAuthMiddleware } from '@gitroom/backend/services/auth/public.auth.middleware';
import { PoliciesGuard } from '@gitroom/backend/services/auth/permissions/permissions.guard';
import { PermissionsService } from '@gitroom/backend/services/auth/permissions/permissions.service';
import { ChatNotificationsService } from '@gitroom/nestjs-libraries/database/prisma/notifications/chat-notifications.service';
import { SetsService } from '@gitroom/nestjs-libraries/database/prisma/sets/sets.service';
import { PostsService } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.service';
import { OrganizationService } from '@gitroom/nestjs-libraries/database/prisma/organizations/organization.service';
import { OAuthService } from '@gitroom/nestjs-libraries/database/prisma/oauth/oauth.service';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import { MediaService } from '@gitroom/nestjs-libraries/database/prisma/media/media.service';
import { NotificationService } from '@gitroom/nestjs-libraries/database/prisma/notifications/notification.service';
import { IntegrationManager } from '@gitroom/nestjs-libraries/integrations/integration.manager';
import { RefreshIntegrationService } from '@gitroom/nestjs-libraries/integrations/refresh.integration.service';
import {
  BadBody,
  UnknownOutcome,
} from '@gitroom/nestjs-libraries/integrations/social.abstract';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import { UsersService } from '@gitroom/nestjs-libraries/database/prisma/users/users.service';
import { AiTextsService } from '@gitroom/nestjs-libraries/chat/ai.texts.service';
import { AiSettingsService } from '@gitroom/nestjs-libraries/database/prisma/ai-settings/ai-settings.service';
import { AdminStatsService } from '@gitroom/nestjs-libraries/database/prisma/admin-stats/admin-stats.service';
import { ClippingService } from '@gitroom/nestjs-libraries/database/prisma/clipping/clipping.service';
import { PostMetricsService } from '@gitroom/nestjs-libraries/database/prisma/post-metrics/post-metrics.service';
import { SubscriptionService } from '@gitroom/nestjs-libraries/database/prisma/subscriptions/subscription.service';
import { WebhooksService } from '@gitroom/nestjs-libraries/database/prisma/webhooks/webhooks.service';

jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/sets/sets.service',
  () => ({ SetsService: class {} })
);
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/posts/posts.service',
  () => ({ PostsService: class {} })
);
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/organizations/organization.service',
  () => ({ OrganizationService: class {} })
);
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/oauth/oauth.service',
  () => ({ OAuthService: class {} })
);
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/media/media.service',
  () => ({ MediaService: class {} })
);
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/notifications/notification.service',
  () => ({ NotificationService: class {} })
);
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/notifications/chat-notifications.service',
  () => ({ ChatNotificationsService: class {} })
);
jest.mock('@gitroom/nestjs-libraries/integrations/integration.manager', () => ({
  IntegrationManager: class {},
  socialIntegrationList: [],
}));
jest.mock(
  '@gitroom/nestjs-libraries/integrations/refresh.integration.service',
  () => ({ RefreshIntegrationService: class {} })
);
jest.mock('@gitroom/nestjs-libraries/chat/ai.texts.service', () => ({
  AiTextsService: class {},
}));
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/ai-settings/ai-settings.service',
  () => ({ AiSettingsService: class {} })
);
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/users/users.service',
  () => ({ UsersService: class {} })
);
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/admin-stats/admin-stats.service',
  () => ({ AdminStatsService: class {} })
);
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/clipping/clipping.service',
  () => ({ ClippingService: class {} })
);
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/subscriptions/subscription.service',
  () => ({ SubscriptionService: class {} })
);
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/webhooks/webhooks.service',
  () => ({ WebhooksService: class {} })
);
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/post-metrics/post-metrics.service',
  () => ({ PostMetricsService: class {} })
);
// the storage loads ES modules jest does not transform
jest.mock('@gitroom/nestjs-libraries/upload/upload.factory', () => ({
  UploadFactory: { createStorage: () => ({}) },
}));
jest.mock('@gitroom/nestjs-libraries/redis/redis.service', () => ({
  ioRedis: { get: jest.fn(), set: jest.fn(), del: jest.fn() },
}));
jest.mock('@gitroom/nestjs-libraries/upload/multer.stream.engine', () => ({
  streamUploadOptions: () => ({}),
}));
jest.mock('@gitroom/nestjs-libraries/upload/upload.module', () => {
  const { Module } = jest.requireActual('@nestjs/common');
  @Module({})
  class UploadModule {}
  return { UploadModule };
});
jest.mock('@gitroom/nestjs-libraries/chat/validation.schemas.helper', () => ({
  getValidationSchemas: jest.fn(),
}));
jest.mock('@gitroom/backend/services/auth/auth.service', () => ({
  AuthService: class {},
}));
jest.mock('@gitroom/nestjs-libraries/services/stripe.service', () => ({
  StripeService: class {},
}));
jest.mock('@gitroom/nestjs-libraries/openai/openai.service', () => ({
  OpenaiService: class {},
}));
jest.mock('@gitroom/nestjs-libraries/openai/extract.content.service', () => ({
  ExtractContentService: class {},
}));
jest.mock('@gitroom/nestjs-libraries/services/codes.service', () => ({
  CodesService: class {},
}));
jest.mock('isomorphic-dompurify', () => ({
  __esModule: true,
  default: { addHook: jest.fn(), sanitize: (value: string) => value },
}));

// a real server on a busy machine needs more than the 5 seconds of Jest
jest.setTimeout(30000);

describe('Public API of what the pages of the panel show', () => {
  const env = { ...process.env };
  const redis = ioRedis as unknown as Record<'get' | 'set' | 'del', jest.Mock>;
  let app: INestApplication;
  let base: string;
  const provider = {
    channelComments: jest.fn(),
    replyToComment: jest.fn(),
    hideComment: jest.fn(),
    viewerSources: jest.fn(),
    viewerSearches: jest.fn(),
    changeVideoCover: jest.fn(),
  };
  const metrics = { scorecard: jest.fn() };
  const posts = {
    videoLanguages: jest.fn(),
    videoCaptions: jest.fn(),
    addVideoLanguage: jest.fn(),
  };
  const texts = {
    translate: jest.fn(),
    suggestTexts: jest.fn(),
    draftReplies: jest.fn(),
    collectSubjects: jest.fn(),
    lastSubjects: jest.fn(),
  };
  const media = {
    getCleanup: jest.fn(),
    previewCleanup: jest.fn(),
    saveCleanup: jest.fn(),
    getMediaByPath: jest.fn(),
  };
  const ai = { get: jest.fn() };
  const webhooks = {
    getWebhooks: jest.fn(),
    createWebhook: jest.fn(),
    updateWebhook: jest.fn(),
    deleteWebhook: jest.fn(),
    createSecret: jest.fn(),
    sendTest: jest.fn(),
    getTotal: jest.fn(),
  };
  const services = {
    ...metrics,
    ...posts,
    ...texts,
    ...media,
    ...ai,
    ...webhooks,
  };
  const manager = {
    getSocialIntegration: (identifier: string) =>
      identifier === 'video' ? provider : {},
  };

  const channel = (id: string, org: string, overrides: object = {}) => ({
    id,
    organizationId: org,
    name: `Channel ${id}`,
    customName: null as string | null,
    picture: null as string | null,
    internalId: `platform-${id}`,
    providerIdentifier: 'video',
    token: 'secret-token',
    tokenExpiration: new Date(Date.now() + 3600 * 1000),
    disabled: false,
    refreshNeeded: false,
    inBetweenSteps: false,
    ...overrides,
  });
  const channels = [
    channel('a1', 'org-a'),
    channel('a2', 'org-a'),
    channel('a3', 'org-a', { refreshNeeded: true }),
    channel('a4', 'org-a', { disabled: true }),
    channel('a5', 'org-a', { providerIdentifier: 'text' }),
    channel('b1', 'org-b'),
  ];

  beforeEach(async () => {
    delete process.env.STRIPE_PUBLISHABLE_KEY;
    delete process.env.STRIPE_SECRET_KEY;
    redis.get.mockReset().mockResolvedValue(null);
    redis.set.mockReset().mockResolvedValue('OK');
    redis.del.mockReset().mockResolvedValue(1);
    provider.channelComments
      .mockReset()
      .mockImplementation(async (internalId: string) => [
        {
          id: `comment-${internalId}`,
          text: 'Harika',
          author: '@ada',
          createdAt: '2026-12-20T10:00:00.000Z',
          own: false,
          url: null,
          canReply: true,
          post: { title: 'Bölüm 4', url: null },
          replies: [],
        },
      ]);
    provider.replyToComment.mockReset().mockResolvedValue({ id: 'reply-1' });
    provider.hideComment.mockReset().mockResolvedValue(undefined);
    provider.viewerSources
      .mockReset()
      .mockResolvedValue([
        { label: 'YouTube search', views: 30, minutesWatched: 60 },
      ]);
    provider.viewerSearches
      .mockReset()
      .mockResolvedValue([{ text: 'masal', views: 12 }]);
    provider.changeVideoCover.mockReset().mockResolvedValue(undefined);

    Object.values(services).forEach((mock) =>
      mock.mockReset().mockResolvedValue({ done: true })
    );

    @Module({
      imports: [],
      exports: [],
      controllers: [PublicIntegrationsController],
      providers: [
        PublicAuthMiddleware,
        PermissionsService,
        { provide: APP_GUARD, useClass: PoliciesGuard },
        {
          provide: IntegrationService,
          // the channels of both organizations, filtered the way Prisma
          // filters them
          useValue: new IntegrationService(
            {
              getIntegrationsList: async (org: string) =>
                channels.filter((p) => p.organizationId === org),
              getActiveIntegrationById: async (id: string, org: string) =>
                channels.find((p) => p.id === id && p.organizationId === org) ||
                null,
            } as any,
            {} as any,
            manager as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any
          ),
        },
        {
          provide: OrganizationService,
          useValue: {
            getOrgByApiKey: async (key: string) =>
              key === 'key-a' ? { id: 'org-a' } : undefined,
          },
        },
        {
          provide: OAuthService,
          useValue: {
            // the role of the member who approved the app
            getOrgByOAuthToken: async (token: string) => ({
              organization: { id: 'org-a' },
              role: token.replace('pos_', ''),
              userId: 'user-1',
            }),
          },
        },
        { provide: PostsService, useValue: posts },
        { provide: MediaService, useValue: media },
        { provide: PostMetricsService, useValue: metrics },
        { provide: AiTextsService, useValue: texts },
        { provide: AiSettingsService, useValue: ai },
        { provide: WebhooksService, useValue: webhooks },
        { provide: IntegrationManager, useValue: manager },
        {
          provide: SubscriptionService,
          useValue: {
            getSubscriptionByOrganizationId: async (): Promise<null> => null,
          },
        },
        ...[
          SetsService,
          NotificationService,
          ChatNotificationsService,
          RefreshIntegrationService,
          UsersService,
          AdminStatsService,
          ClippingService,
        ].map((provide) => ({ provide, useValue: {} })),
      ],
    })
    class TestModule extends PublicApiModule {}

    const moduleRef = await Test.createTestingModule({
      imports: [TestModule],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalPipes(new ValidationPipe({ transform: true }));
    await app.listen(0);
    base = `${await app.getUrl()}/public/v1`.replace('[::1]', 'localhost');
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await app?.close();
    process.env = { ...env };
  });

  const call = async (
    method: string,
    path: string,
    key?: string,
    body?: object
  ) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(key ? { Authorization: key } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: await res.json() };
  };
  const list = (query = '', key = 'key-a') =>
    call('GET', `/comments${query}`, key);
  const sources = (id: string, key = 'key-a') =>
    call('GET', `/analytics/${id}/sources`, key);
  const answer = { commentId: 'c1', message: '  Teşekkürler ' };
  const reply = (id: string, body: object = answer, key = 'key-a') =>
    call('POST', `/comments/${id}/reply`, key, body);
  const hide = (
    id: string,
    body: object = { commentId: 'c1', hidden: true },
    key = 'key-a'
  ) => call('POST', `/comments/${id}/hide`, key, body);

  const image = 'https://postiz.test/uploads/2026/12/27/cover.jpg';
  const cover = (
    id: string,
    video = 'a-B_1',
    body: object = { path: image },
    key = 'key-a'
  ) => call('POST', `/integrations/${id}/videos/${video}/cover`, key, body);

  const expectNothingAsked = () =>
    Object.values(provider).forEach((mock) =>
      expect(mock).not.toHaveBeenCalled()
    );

  it('answers 401 without an API key', async () => {
    const answers = [
      await list('', ''),
      await sources('a1', ''),
      await reply('a1', answer, ''),
      await hide('a1', { commentId: 'c1', hidden: true }, ''),
      await cover('a1', 'v1', { path: image }, ''),
    ];

    expect(answers.map((p) => p.status)).toEqual([401, 401, 401, 401, 401]);
    expectNothingAsked();
  });

  const srt = '1\n00:00:01,000 --> 00:00:02,000\nMerhaba';
  const comment = {
    id: 'c1',
    own: false,
    text: 'Harika',
    post: 'Bölüm 4',
    replies: [] as object[],
  };
  const part = {
    from: 'tr',
    language: 'en',
    title: 'Bölüm 4',
    maxTitle: 100,
    description: '',
    lines: ['Merhaba'],
  };
  const english = {
    from: 'tr',
    language: 'en',
    title: 'Episode 4',
    description: '',
  };
  const episode = {
    integration: 'a1',
    captions: srt,
    title: '',
    description: '',
  };
  const cleanup = { enabled: true, days: 7 };
  const hook = {
    name: 'Automation',
    url: 'https://93.184.216.34/postiz',
    integrations: [{ id: 'a1' }],
    events: ['post.failed'],
  };
  const routes: [string, string, jest.Mock, unknown[], object | undefined][] = [
    ['GET', '/analytics/scorecard', services.scorecard, [168], undefined],
    [
      'GET',
      '/analytics/scorecard?hours=24',
      services.scorecard,
      [24],
      undefined,
    ],
    [
      'POST',
      '/comments/drafts',
      services.draftReplies,
      [{ comments: [comment] }],
      { comments: [comment] },
    ],
    ['GET', '/comments/subjects', services.lastSubjects, [], undefined],
    ['POST', '/comments/subjects', services.collectSubjects, [], undefined],
    ['GET', '/posts/p1/languages', services.videoLanguages, ['p1'], undefined],
    [
      'POST',
      '/posts/p1/languages',
      services.addVideoLanguage,
      ['p1', english],
      english,
    ],
    [
      'GET',
      '/posts/p1/captions?language=tr',
      services.videoCaptions,
      ['p1', 'tr'],
      undefined,
    ],
    ['POST', '/posts/translate', services.translate, [part], part],
    ['POST', '/posts/caption-texts', services.suggestTexts, [episode], episode],
    ['GET', '/media/cleanup', services.getCleanup, [], undefined],
    [
      'GET',
      '/media/cleanup/preview?days=7',
      services.previewCleanup,
      [7],
      undefined,
    ],
    ['PUT', '/media/cleanup', services.saveCleanup, [cleanup], cleanup],
    ['GET', '/settings/ai', services.get, [], undefined],
    ['GET', '/webhooks', services.getWebhooks, [], undefined],
    ['POST', '/webhooks', services.createWebhook, [hook], hook],
    [
      'PUT',
      '/webhooks',
      services.updateWebhook,
      [{ id: 'w1', ...hook }],
      { id: 'w1', ...hook },
    ],
    ['DELETE', '/webhooks/w1', services.deleteWebhook, ['w1'], undefined],
    ['POST', '/webhooks/w1/secret', services.createSecret, ['w1'], undefined],
  ];

  it.each(routes)(
    'answers %s %s for the organization of the key only',
    async (method, path, service, args, body) => {
      expect((await call(method, path, '', body)).status).toBe(401);
      expect(service).not.toHaveBeenCalled();

      expect(await call(method, path, 'key-a', body)).toEqual({
        status: method === 'POST' ? 201 : 200,
        body: { done: true },
      });
      expect(service.mock.calls).toEqual([['org-a', ...args]]);
    }
  );

  it.each([
    ['GET', '/analytics/scorecard?hours=5', undefined],
    ['GET', '/posts/p1/captions?language=tr%26id', undefined],
    ['GET', '/media/cleanup/preview?days=0', undefined],
    ['PUT', '/media/cleanup', { enabled: true, days: 0 }],
    ['POST', '/posts/p1/languages', { ...english, title: '' }],
    ['POST', '/posts/translate', { ...part, lines: Array(26).fill('a') }],
    ['POST', '/posts/caption-texts', { ...episode, captions: 'no timings' }],
    ['POST', '/comments/drafts', { comments: Array(11).fill(comment) }],
    ['POST', '/webhooks', { ...hook, url: 'https://127.0.0.1/postiz' }],
    ['POST', '/webhooks', { ...hook, integrations: 'a1' }],
    ['PUT', '/webhooks', { id: 'w1', ...hook, integrations: [{ id: 1 }] }],
    ['PUT', '/webhooks', { id: 'w1', ...hook, events: ['post.deleted'] }],
    ['POST', '/webhooks/send?url=http://93.184.216.34/postiz', [{ id: 'p1' }]],
  ])('refuses %s %s with a wrong value', async (method, path, body) => {
    expect((await call(method, path, 'key-a', body)).status).toBe(400);
    Object.values(services).forEach((mock) =>
      expect(mock).not.toHaveBeenCalled()
    );
  });

  it('lets only an admin switch the cleanup of the media', async () => {
    const save = (key: string) => call('PUT', '/media/cleanup', key, cleanup);

    expect((await save('pos_USER')).status).toBe(402);
    expect(services.saveCleanup).not.toHaveBeenCalled();
    expect((await call('GET', '/media/cleanup', 'pos_USER')).status).toBe(200);
    expect((await save('pos_ADMIN')).status).toBe(200);
  });

  it('sends the test of a webhook and says when it did not arrive', async () => {
    const send = (key: string) =>
      call('POST', `/webhooks/send?id=w1&url=${hook.url}`, key, [{ id: 'p1' }]);

    expect((await send('')).status).toBe(401);
    expect((await send('key-a')).body).toEqual({ send: true });
    expect(services.sendTest.mock.calls).toEqual([
      ['org-a', { id: 'w1', url: hook.url }, [{ id: 'p1' }]],
    ]);

    services.sendTest.mockRejectedValue(new Error('refused'));
    expect((await send('key-a')).body).toEqual({ send: false });
  });

  it('keeps the limits of the plan', async () => {
    process.env.STRIPE_PUBLISHABLE_KEY = 'pk_test';
    services.getTotal.mockResolvedValue(0);
    const limited = routes.filter(([method, path]) =>
      [
        'POST /comments/drafts',
        'POST /comments/subjects',
        'POST /posts/translate',
        'POST /posts/caption-texts',
        'POST /webhooks',
      ].includes(`${method} ${path}`)
    );

    expect(limited).toHaveLength(5);
    for (const [method, path, service, , body] of limited) {
      expect((await call(method, path, 'key-a', body)).status).toBe(402);
      expect(service).not.toHaveBeenCalled();
    }
  });

  it('says what can be asked about a channel', async () => {
    const { body } = await call('GET', '/integrations', 'key-a');
    const features = (id: string) => {
      const found = body.find((p: { id: string }) => p.id === id);
      return {
        uploadCaptions: found.uploadCaptions,
        videoLanguages: found.videoLanguages,
        channelVideos: found.channelVideos,
        viewerCountries: found.viewerCountries,
        viewerSources: found.viewerSources,
        comments: found.comments,
        videoCover: found.videoCover,
      };
    };

    const none = {
      uploadCaptions: false,
      videoLanguages: false,
      channelVideos: false,
      viewerCountries: false,
      viewerSources: false,
      comments: false,
      videoCover: false,
    };
    expect(features('a1')).toEqual({
      ...none,
      viewerSources: true,
      comments: true,
      videoCover: true,
    });
    expect(features('a5')).toEqual(none);
    expect(JSON.stringify(body)).not.toContain('secret-token');
  });

  // a tool could raise the limit that is there to stop it
  it.each(['PUT', 'DELETE'])(
    'has no %s for the settings of Claude',
    async (method) => {
      expect((await call(method, '/settings/ai', 'key-a')).status).toBe(404);
    }
  );

  it('knows no channel of another organization', async () => {
    for (const refused of [
      await list('?integration=b1'),
      await sources('b1'),
      await reply('b1'),
      await hide('b1'),
      await cover('b1'),
    ]) {
      expect(refused).toMatchObject({
        status: 404,
        body: { code: 'channel_not_found' },
      });
    }
    expectNothingAsked();
  });

  it('lists the comments of the channels of the organization', async () => {
    const { status, body } = await list();

    expect(status).toBe(200);
    expect(body.channels.map((p: any) => [p.id, p.error?.code])).toEqual([
      ['a1', undefined],
      ['a2', undefined],
      ['a3', 'channel_unavailable'],
    ]);
    expect(body.comments.map((p: any) => [p.channel, p.id])).toEqual([
      ['a1', 'comment-platform-a1'],
      ['a2', 'comment-platform-a2'],
    ]);
    expect(JSON.stringify(body)).not.toContain('secret-token');
  });

  it('lists the comments of one channel and asks only its platform', async () => {
    const { status, body } = await list('?integration=a2');

    expect(status).toBe(200);
    expect(body.channels.map((p: any) => p.id)).toEqual(['a2']);
    expect(body.comments.map((p: any) => p.channel)).toEqual(['a2']);
    expect(provider.channelComments.mock.calls.map(([id]) => id)).toEqual([
      'platform-a2',
    ]);
  });

  it('names the reason when the one channel can not be read', async () => {
    const { status, body } = await list('?integration=a3');

    expect(status).toBe(200);
    expect(body.channels[0].error.code).toBe('channel_unavailable');
    expect(body.comments).toEqual([]);
  });

  it.each([
    ['a disabled channel', '?integration=a4', 404, 'channel_not_found'],
    [
      'a platform without comments',
      '?integration=a5',
      404,
      'channel_not_found',
    ],
    // a script whose variable is empty would get the comments of all channels
    ['an empty channel', '?integration=', 400, undefined],
    ['two channels', '?integration=a1&integration=a2', 400, undefined],
  ])('lists nothing for %s', async (_name, query, status, code) => {
    const refused = await list(query);
    expect([refused.status, refused.body.code]).toEqual([status, code]);
    expectNothingAsked();
  });

  it('reads how the viewers found a channel', async () => {
    expect(await sources('a1')).toEqual({
      status: 200,
      body: {
        days: 90,
        sources: [
          { label: 'YouTube search', views: 30, minutesWatched: 60, share: 1 },
        ],
        searches: [{ text: 'masal', views: 12 }],
      },
    });
    expect(await sources('a5')).toMatchObject({
      status: 400,
      body: { code: 'unsupported_provider' },
    });
  });

  it('answers a comment once', async () => {
    const sent = await reply('a1');
    expect(sent).toMatchObject({
      status: 201,
      body: { id: 'reply-1', text: 'Teşekkürler', own: true },
    });

    redis.get.mockImplementation(async (key: string) =>
      key.endsWith(':replied:c1') ? 'reply-1' : null
    );
    expect(await reply('a1')).toMatchObject({
      status: 409,
      body: { code: 'already_answered', replyId: 'reply-1' },
    });
    expect(provider.replyToComment.mock.calls).toEqual([
      ['secret-token', 'c1', 'Teşekkürler'],
    ]);

    // the caller saw the first reply and wants a second one
    expect((await reply('a1', { ...answer, seen: ['reply-1'] })).status).toBe(
      201
    );
  });

  it('hides a comment and shows it again', async () => {
    for (const hidden of [true, false]) {
      expect(await hide('a1', { commentId: 'c1', hidden })).toEqual({
        status: 201,
        body: { hidden },
      });
      expect(provider.hideComment).toHaveBeenLastCalledWith(
        'secret-token',
        'c1',
        hidden
      );
    }
  });

  it.each([
    ['refused', 400, new BadBody('video', '{}', '{}', 'No')],
    ['unknown', 503, new UnknownOutcome('video', '{}')],
  ])('keeps the codes of the panel (%s)', async (code, status, err) => {
    provider.replyToComment.mockRejectedValue(err);
    provider.hideComment.mockRejectedValue(err);

    expect(await reply('a1')).toMatchObject({
      status,
      body: { code: `reply_${code}` },
    });
    expect(await hide('a1')).toMatchObject({
      status,
      body: { code: `hide_${code}` },
    });
  });

  it('refuses a comment that is none', async () => {
    const answers = [
      await reply('a1', { commentId: '1/../me', message: 'Hi' }),
      await reply('a1', { commentId: 'c1', message: '  ' }),
      await hide('a1', { commentId: '..', hidden: true }),
      await hide('a1', { commentId: 'c1', hidden: 'false' }),
    ];

    expect(answers.map((p) => p.status)).toEqual([400, 400, 400, 400]);
    expectNothingAsked();
  });

  it('changes the cover of a video with an image of the organization', async () => {
    services.getMediaByPath.mockResolvedValue({ id: 'm1', path: image });

    expect(await cover('a1')).toEqual({
      status: 201,
      body: { changed: true },
    });
    expect(services.getMediaByPath.mock.calls).toEqual([['org-a', image]]);
    expect(provider.changeVideoCover.mock.calls).toEqual([
      ['secret-token', 'a-B_1', image],
    ]);
  });

  it('takes no cover that is not in the media of the organization', async () => {
    services.getMediaByPath.mockResolvedValue(null);

    expect(await cover('a1')).toMatchObject({
      status: 404,
      body: { code: 'media_not_found' },
    });
    expectNothingAsked();
  });

  it('answers with the reason a cover was refused', async () => {
    const message =
      'The user has uploaded too many thumbnails recently. Please try the request again later.';
    provider.changeVideoCover.mockRejectedValue(
      new BadBody('video', JSON.stringify({ error: { message } }), '{}')
    );

    expect(await cover('a1')).toEqual({
      status: 400,
      body: { code: 'cover_refused', message },
    });
    expect(await cover('a3')).toMatchObject({
      status: 400,
      body: { code: 'channel_unavailable' },
    });
    expect(await cover('a5')).toMatchObject({
      status: 400,
      body: { code: 'unsupported_provider' },
    });
  });

  it.each([
    ['a video id with a path', '1%2F..%2Fme', { path: image }],
    ['a video id with a query', '1%3Ffields=id', { path: image }],
    ['no image', 'v1', {}],
    ['a video as the image', 'v1', { path: image.replace('.jpg', '.mp4') }],
    ['an image that is no text', 'v1', { path: [image] }],
  ])('refuses %s', async (_name, video, body) => {
    expect((await cover('a1', video, body)).status).toBe(400);
    expect(services.getMediaByPath).not.toHaveBeenCalled();
    expectNothingAsked();
  });

  it('lets an app of a member do what the member can do in the panel', async () => {
    expect((await list('', 'pos_USER')).status).toBe(200);
    expect((await reply('a1', answer, 'pos_USER')).status).toBe(201);
    expect(
      (await hide('a1', { commentId: 'c1', hidden: true }, 'pos_USER')).status
    ).toBe(201);
  });
});
