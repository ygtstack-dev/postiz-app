import 'reflect-metadata';
import { INestApplication, Module, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PublicApiModule } from '@gitroom/backend/public-api/public.api.module';
import { PublicIntegrationsController } from '@gitroom/backend/public-api/routes/v1/public.integrations.controller';
import { PublicAuthMiddleware } from '@gitroom/backend/services/auth/public.auth.middleware';
import { SetsService } from '@gitroom/nestjs-libraries/database/prisma/sets/sets.service';
import { SetsRepository } from '@gitroom/nestjs-libraries/database/prisma/sets/sets.repository';
import { PostsService } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.service';
import { OrganizationService } from '@gitroom/nestjs-libraries/database/prisma/organizations/organization.service';
import { OAuthService } from '@gitroom/nestjs-libraries/database/prisma/oauth/oauth.service';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import { MediaService } from '@gitroom/nestjs-libraries/database/prisma/media/media.service';
import { NotificationService } from '@gitroom/nestjs-libraries/database/prisma/notifications/notification.service';
import { ChatNotificationsService } from '@gitroom/nestjs-libraries/database/prisma/notifications/chat-notifications.service';
import { IntegrationManager } from '@gitroom/nestjs-libraries/integrations/integration.manager';
import { RefreshIntegrationService } from '@gitroom/nestjs-libraries/integrations/refresh.integration.service';
import { UsersService } from '@gitroom/nestjs-libraries/database/prisma/users/users.service';
import { WebhooksService } from '@gitroom/nestjs-libraries/database/prisma/webhooks/webhooks.service';
import { AiTextsService } from '@gitroom/nestjs-libraries/chat/ai.texts.service';
import { AiSettingsService } from '@gitroom/nestjs-libraries/database/prisma/ai-settings/ai-settings.service';
import { AdminStatsService } from '@gitroom/nestjs-libraries/database/prisma/admin-stats/admin-stats.service';
import { ClippingService } from '@gitroom/nestjs-libraries/database/prisma/clipping/clipping.service';
import { PostMetricsService } from '@gitroom/nestjs-libraries/database/prisma/post-metrics/post-metrics.service';
import { SubscriptionService } from '@gitroom/nestjs-libraries/database/prisma/subscriptions/subscription.service';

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
  '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service',
  () => ({ IntegrationService: class {} })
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
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/webhooks/webhooks.service',
  () => ({ WebhooksService: class {} })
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
  '@gitroom/nestjs-libraries/database/prisma/post-metrics/post-metrics.service',
  () => ({ PostMetricsService: class {} })
);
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
jest.mock('@gitroom/nestjs-libraries/redis/redis.service', () => ({
  ioRedis: {},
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
jest.mock(
  '@gitroom/backend/services/auth/permissions/permissions.service',
  () => ({ PermissionsService: class {} })
);
jest.mock(
  '@gitroom/backend/services/auth/permissions/permissions.guard',
  () => ({ PoliciesGuard: class {} })
);

const SRT = '1\n00:00:00,000 --> 00:00:02,000\nMerhaba\n';

// a real server on a busy machine needs more than the 5 seconds of Jest
jest.setTimeout(30000);

describe('Public API sets, captions and channel videos', () => {
  let app: INestApplication;
  let base: string;
  let stored: {
    id: string;
    organizationId: string;
    name: string;
    content: string;
  }[];
  const uploadCaptions = jest.fn();
  const channelVideos = jest.fn();
  const viewerCountries = jest.fn();
  const metrics = {
    compare: jest.fn(),
    bestTimes: jest.fn(),
    history: jest.fn(),
    moments: jest.fn(),
  };
  const posts = {
    mapTypeToPost: jest.fn(),
    validatePosts: jest.fn(),
    createPost: jest.fn(),
    createPostOnce: jest.fn(),
    updatePostDate: jest.fn(),
  };

  beforeEach(async () => {
    stored = [
      {
        id: 'set-a',
        organizationId: 'org-a',
        name: 'Karadeniz',
        content: '{}',
      },
      { id: 'set-b', organizationId: 'org-b', name: 'Asya', content: '{}' },
    ];
    uploadCaptions.mockReset().mockResolvedValue({ result: true });
    channelVideos.mockReset().mockResolvedValue([{ id: '730' }]);
    viewerCountries.mockReset().mockResolvedValue({ countries: [] });
    Object.values(metrics).forEach((mock) =>
      mock.mockReset().mockReturnValue([])
    );
    posts.mapTypeToPost.mockReset().mockImplementation(async (body) => body);
    posts.validatePosts.mockReset().mockResolvedValue([]);
    posts.createPost.mockReset().mockResolvedValue([{ postId: 'post-1' }]);
    posts.createPostOnce.mockReset();
    posts.updatePostDate.mockReset().mockResolvedValue({ postId: 'post-1' });

    // the sets of both organizations, filtered the way Prisma filters them
    const matches = (where: any) => (set: any) =>
      Object.entries(where).every(([field, value]) => set[field] === value);
    const sets = {
      findUnique: jest.fn(
        async ({ where }: any) => stored.find(matches(where)) || null
      ),
      findMany: jest.fn(async ({ where }: any) =>
        stored.filter(matches(where))
      ),
      deleteMany: jest.fn(async ({ where }: any) => {
        const before = stored.length;
        stored = stored.filter((set) => !matches(where)(set));
        return { count: before - stored.length };
      }),
      upsert: jest.fn(async ({ where, create, update }: any) => {
        const found = stored.find(matches(where));
        if (found) {
          Object.assign(found, update);
          return found;
        }
        stored.push(create);
        return create;
      }),
    };

    // the real module's middleware wiring, with its controller and our fakes
    @Module({
      imports: [],
      exports: [],
      controllers: [PublicIntegrationsController],
      providers: [
        PublicAuthMiddleware,
        {
          provide: SetsService,
          useValue: new SetsService(
            new SetsRepository({ model: { sets } } as any),
            {
              holdMediaCleanup: (_org: string, run: () => unknown) => run(),
            } as any
          ),
        },
        { provide: PostsService, useValue: { uploadCaptions, ...posts } },
        {
          provide: IntegrationService,
          useValue: { channelVideos, viewerCountries },
        },
        { provide: PostMetricsService, useValue: metrics },
        {
          provide: OrganizationService,
          useValue: {
            getOrgByApiKey: async (key: string) =>
              key === 'key-a' ? { id: 'org-a' } : undefined,
          },
        },
        ...[
          OAuthService,
          MediaService,
          NotificationService,
          ChatNotificationsService,
          IntegrationManager,
          RefreshIntegrationService,
          UsersService,
          AiTextsService,
          AiSettingsService,
          AdminStatsService,
          ClippingService,
          SubscriptionService,
          WebhooksService,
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
    await app?.close();
  });

  const call = (path: string, init: RequestInit = {}, key?: string) =>
    fetch(`${base}${path}`, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        ...(key ? { Authorization: key } : {}),
      },
    });

  it('answers 401 to every set and captions call without an API key', async () => {
    const responses = await Promise.all([
      call('/sets'),
      call('/sets', { method: 'POST', body: '{"name":"x","content":"{}"}' }),
      call('/sets/set-a', { method: 'DELETE' }),
      call('/posts/post-1/captions', {
        method: 'POST',
        body: JSON.stringify({ captions: SRT }),
      }),
    ]);

    expect(responses.map((res) => res.status)).toEqual([401, 401, 401, 401]);
    expect(stored).toHaveLength(2);
    expect(uploadCaptions).not.toHaveBeenCalled();
  });

  it('lists only the sets of the organization of the key', async () => {
    const res = await call('/sets', {}, 'key-a');

    expect(res.status).toBe(200);
    expect((await res.json()).map((set: any) => set.id)).toEqual(['set-a']);
  });

  it('saves a set without its captions file and updates it by id', async () => {
    const created = await call(
      '/sets',
      {
        method: 'POST',
        body: JSON.stringify({
          name: 'Hikâye kartı',
          content: JSON.stringify({
            posts: [{ settings: { captions: SRT, captions_language: 'tr' } }],
          }),
        }),
      },
      'key-a'
    );
    const { id } = await created.json();
    const content = JSON.parse(stored.find((set) => set.id === id)!.content);
    expect(content.posts[0].settings).toEqual({ captions_language: 'tr' });

    const updated = await call(
      '/sets',
      {
        method: 'POST',
        body: JSON.stringify({ id, name: 'Hikâye', content: '{}' }),
      },
      'key-a'
    );

    expect([created.status, updated.status]).toEqual([201, 201]);
    const saved = stored.filter((set) => set.organizationId === 'org-a');
    expect(saved.map((set) => set.name)).toEqual(['Karadeniz', 'Hikâye']);
    expect(stored.find((set) => set.id === id)?.organizationId).toBe('org-a');
  });

  it('cannot overwrite a set of another organization', async () => {
    const res = await call(
      '/sets',
      {
        method: 'POST',
        body: JSON.stringify({ id: 'set-b', name: 'Ele geçir', content: '{}' }),
      },
      'key-a'
    );

    expect(res.status).toBe(404);
    expect(stored.filter((set) => set.id === 'set-b')).toEqual([
      expect.objectContaining({ organizationId: 'org-b', name: 'Asya' }),
    ]);
  });

  it('deletes a set of the organization of the key', async () => {
    const res = await call('/sets/set-a', { method: 'DELETE' }, 'key-a');

    expect(res.status).toBe(200);
    expect(stored.map((set) => set.id)).toEqual(['set-b']);
  });

  it('cannot delete a set of another organization', async () => {
    const res = await call('/sets/set-b', { method: 'DELETE' }, 'key-a');

    expect(res.status).toBe(404);
    expect(stored.map((set) => set.id)).toEqual(['set-a', 'set-b']);
  });

  it('lists the videos of a channel for the organization of the key', async () => {
    const res = await call('/analytics/ch-1/videos?days=7', {}, 'key-a');

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([{ id: '730' }]);
    expect(channelVideos).toHaveBeenCalledWith('org-a', 'ch-1', 7);
  });

  it('reads the videos of the last 30 days when no days are given', async () => {
    await call('/analytics/ch-1/videos', {}, 'key-a');

    expect(channelVideos).toHaveBeenCalledWith('org-a', 'ch-1', 30);
  });

  it('refuses days outside 1 to 365', async () => {
    for (const days of ['0', '366', 'abc']) {
      const res = await call(
        `/analytics/ch-1/videos?days=${days}`,
        {},
        'key-a'
      );
      expect(res.status).toBe(400);
    }
    expect(channelVideos).not.toHaveBeenCalled();
  });

  it('lists no videos without an API key', async () => {
    const res = await call('/analytics/ch-1/videos');

    expect(res.status).toBe(401);
    expect(channelVideos).not.toHaveBeenCalled();
  });

  it('uploads captions to a post of the organization of the key', async () => {
    const res = await call(
      '/posts/post-1/captions',
      { method: 'POST', body: JSON.stringify({ captions: SRT }) },
      'key-a'
    );

    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ result: true });
    expect(uploadCaptions).toHaveBeenCalledWith('org-a', 'post-1', {
      captions: SRT,
    });
  });

  it('refuses captions without SRT timings', async () => {
    const res = await call(
      '/posts/post-1/captions',
      { method: 'POST', body: JSON.stringify({ captions: 'Merhaba' }) },
      'key-a'
    );

    expect(res.status).toBe(400);
    expect(uploadCaptions).not.toHaveBeenCalled();
  });

  const episode = {
    type: 'schedule',
    date: '2027-01-01T18:00:00.000Z',
    posts: [
      {
        integration: { id: 'ch-1' },
        value: [{ content: '', image: [] as object[] }],
        settings: { title: 'Bölüm' },
      },
    ],
  };
  const save = (body: object, headers: Record<string, string> = {}) =>
    fetch(`${base}/posts`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'key-a',
        ...headers,
      },
      body: JSON.stringify(body),
    });

  it('creates a post with the settings of a set of the organization', async () => {
    stored[0].content = JSON.stringify({
      posts: [{ integration: { id: 'ch-1' }, settings: { type: 'public' } }],
    });

    const res = await save({ ...episode, setId: 'set-a' });

    expect(res.status).toBe(201);
    const [org, body] = posts.createPost.mock.calls[0];
    expect(org).toBe('org-a');
    expect(body.posts[0].settings).toEqual({ type: 'public', title: 'Bölüm' });
    expect(body).not.toHaveProperty('setId');
    expect(body).toMatchObject({ tags: [], shortLink: false });
  });

  it('creates nothing with a set of another organization', async () => {
    const res = await save({ ...episode, setId: 'set-b' });

    expect(res.status).toBe(404);
    expect((await res.json()).code).toBe('set_not_found');
    expect(posts.createPost).not.toHaveBeenCalled();
  });

  it('creates once per idempotency key and says when it repeats an answer', async () => {
    posts.createPostOnce
      .mockImplementationOnce(async (_org, _key, _request, create) => ({
        posts: await create('batch-1'),
        replayed: false,
      }))
      .mockResolvedValueOnce({ posts: [{ postId: 'post-1' }], replayed: true });

    const first = await save(episode, { 'Idempotency-Key': 'episode-1' });
    const second = await save(episode, { 'Idempotency-Key': 'episode-1' });

    expect(posts.createPostOnce.mock.calls[0].slice(0, 3)).toEqual([
      'org-a',
      'episode-1',
      episode,
    ]);
    expect(posts.createPost).toHaveBeenCalledTimes(1);
    expect(posts.createPost.mock.calls[0]).toContain('batch-1');
    expect(first.headers.get('idempotent-replayed')).toBeNull();
    expect(second.headers.get('idempotent-replayed')).toBe('true');
    expect(await second.json()).toEqual(await first.json());
  });

  it('looks for the tags of the set when it finds an interrupted request', async () => {
    stored.push({
      id: 'set-tags',
      organizationId: 'org-a',
      name: 'Haber',
      content: JSON.stringify({
        tags: [{ value: 'news', label: 'news' }],
        posts: episode.posts,
      }),
    });
    posts.createPostOnce.mockImplementationOnce(
      async (_org, _key, _request, _create, requestTags) => ({
        posts: await requestTags(),
        replayed: true,
      })
    );

    const res = await save(
      { ...episode, setId: 'set-tags' },
      { 'Idempotency-Key': 'episode-2' }
    );

    expect(await res.json()).toEqual([{ value: 'news', label: 'news' }]);
  });

  it('moves a post of the organization of the key to a real date', async () => {
    const move = (date: unknown, key?: string, timezone?: string) =>
      call(
        '/posts/post-1/date',
        { method: 'PUT', body: JSON.stringify({ date, timezone }) },
        key
      );

    expect((await move(episode.date)).status).toBe(401);
    for (const date of [
      'tomorrow',
      '2027-W52-4',
      '2027-366',
      '2027-02-31T10:00:00Z',
    ]) {
      expect((await move(date, 'key-a')).status).toBe(400);
    }
    expect(
      (await move('2027-02-03T10:00:00', 'key-a', 'Mars/Olympus')).status
    ).toBe(400);
    expect(posts.updatePostDate).not.toHaveBeenCalled();

    expect((await move(episode.date, 'key-a')).status).toBe(200);
    expect(posts.updatePostDate).toHaveBeenCalledWith(
      'org-a',
      'post-1',
      episode.date,
      undefined
    );

    const zone = 'Europe/Istanbul';
    await move('2027-02-03T21:00:00', 'key-a', zone);
    expect(posts.updatePostDate).toHaveBeenLastCalledWith(
      'org-a',
      'post-1',
      '2027-02-03T21:00:00',
      zone
    );
  });

  it('compares posts only at an age that is kept, in a real time zone', async () => {
    const status = async (path: string) =>
      (await call(`/analytics/${path}`, {}, 'key-a')).status;

    expect(await status('ch-1/compare')).toBe(200);
    expect(await status('ch-1/compare?hours=72')).toBe(200);
    expect(metrics.compare.mock.calls).toEqual([
      ['org-a', 'ch-1', 24],
      ['org-a', 'ch-1', 72],
    ]);
    expect(await status('ch-1/compare?hours=25')).toBe(400);

    expect(await status('ch-1/best-times?timezone=Europe/Istanbul')).toBe(200);
    expect(metrics.bestTimes).toHaveBeenCalledWith(
      'org-a',
      'ch-1',
      'Europe/Istanbul'
    );
    expect(await status('ch-1/best-times?timezone=Mars')).toBe(400);

    expect(await status('post/post-1/history')).toBe(200);
    expect(metrics.history).toHaveBeenCalledWith('org-a', 'post-1');
  });

  it('tells where viewers left and where they are, only with an API key', async () => {
    const paths = [
      '/analytics/post/post-1/moments',
      '/analytics/ch-1/countries',
    ];

    for (const path of paths) {
      expect((await call(path)).status).toBe(401);
    }
    expect(metrics.moments).not.toHaveBeenCalled();
    expect(viewerCountries).not.toHaveBeenCalled();

    for (const path of paths) {
      expect((await call(path, {}, 'key-a')).status).toBe(200);
    }
    expect(metrics.moments).toHaveBeenCalledWith('org-a', 'post-1');
    expect(viewerCountries).toHaveBeenCalledWith('org-a', 'ch-1');
  });
});
