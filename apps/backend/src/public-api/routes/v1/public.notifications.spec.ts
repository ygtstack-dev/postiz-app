import 'reflect-metadata';
import {
  HttpException,
  INestApplication,
  Module,
  ValidationPipe,
} from '@nestjs/common';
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
import { UnknownOutcome } from '@gitroom/nestjs-libraries/integrations/social.abstract';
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

describe('Public API notifications in a chat', () => {
  const env = { ...process.env };
  let app: INestApplication;
  let base: string;
  let channels: Record<string, any>[];
  const sendNotification = jest.fn();
  const getNotificationsPaginated = jest.fn();

  const settings = {
    channel: 'chat-a',
    report: true,
    time: '21:15',
    takeoff: true,
    factor: 2.5,
    slowStart: false,
    emptyDays: true,
    problems: false,
  };

  beforeEach(async () => {
    delete process.env.STRIPE_PUBLISHABLE_KEY;
    delete process.env.STRIPE_SECRET_KEY;
    channels = ['a', 'b'].map((name) => ({
      id: `chat-${name}`,
      organizationId: `org-${name}`,
      name: `Chat ${name}`,
      customName: null,
      picture: null,
      providerIdentifier: 'chat',
      disabled: false,
      refreshNeeded: false,
      inBetweenSteps: false,
      additionalSettings: '[]',
      token: 'secret-token',
    }));
    sendNotification.mockReset().mockResolvedValue(undefined);
    getNotificationsPaginated.mockReset().mockResolvedValue({
      notifications: [],
    });

    // the channels of both organizations, filtered the way Prisma filters them
    const ofOrganization = async (org: string) =>
      channels.filter((p) => p.organizationId === org);
    const provider = { name: 'Chat', sendNotification };

    @Module({
      imports: [],
      exports: [],
      controllers: [PublicIntegrationsController],
      providers: [
        PublicAuthMiddleware,
        PermissionsService,
        { provide: APP_GUARD, useClass: PoliciesGuard },
        {
          provide: ChatNotificationsService,
          useValue: new ChatNotificationsService(
            {
              getChannels: ofOrganization,
              getMarkedChannels: async (org: string, marker: string) =>
                (await ofOrganization(org)).filter((p) =>
                  p.additionalSettings.includes(marker)
                ),
              saveAdditionalSettings: async (
                org: string,
                list: { id: string; additionalSettings: string }[]
              ) =>
                list.forEach(({ id, additionalSettings }) =>
                  Object.assign(
                    channels.find(
                      (p) => p.id === id && p.organizationId === org
                    )!,
                    { additionalSettings }
                  )
                ),
            } as any,
            {
              sendNotification,
              inTime: (work: Promise<unknown>) => work,
            } as any,
            {
              getAllowedSocialsIntegrations: () => ['chat'],
              getSocialIntegration: () => provider,
            } as any
          ),
        },
        {
          provide: NotificationService,
          useValue: { getNotificationsPaginated },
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
        ...[
          SetsService,
          PostsService,
          IntegrationService,
          MediaService,
          IntegrationManager,
          RefreshIntegrationService,
          UsersService,
          AiTextsService,
          AiSettingsService,
          AdminStatsService,
          ClippingService,
          SubscriptionService,
          PostMetricsService,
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
    base = `${await app.getUrl()}/public/v1/notifications`.replace(
      '[::1]',
      'localhost'
    );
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
  const read = (key?: string) => call('GET', '/settings', key);
  const save = (body: object, key?: string) =>
    call('PUT', '/settings', key, body);
  const test = (key?: string) => call('POST', '/test', key);

  it('answers 401 without an API key', async () => {
    const answers = [await read(), await save(settings), await test()];

    expect(answers.map((p) => p.status)).toEqual([401, 401, 401]);
    expect(channels.every((p) => p.additionalSettings === '[]')).toBe(true);
    expect(sendNotification).not.toHaveBeenCalled();
  });

  it('shows the settings and the channels of the organization of the key', async () => {
    const { status, body } = await read('key-a');

    expect(status).toBe(200);
    expect(body).toMatchObject({ channel: null, report: false, time: '22:30' });
    expect(body.channels).toEqual([
      { id: 'chat-a', name: 'Chat a', picture: null, identifier: 'chat' },
    ]);
    expect(JSON.stringify(body)).not.toContain('secret-token');
  });

  it('saves the settings, and switches them off without a channel', async () => {
    const saved = await save(settings, 'key-a');
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject(settings);
    expect((await read('key-a')).body).toMatchObject(settings);

    await save({ ...settings, channel: null }, 'key-a');
    expect((await read('key-a')).body).toMatchObject({
      channel: null,
      report: false,
    });
  });

  it.each([
    ['a time without its zero', { time: '9:30' }],
    ['an hour that is not there', { time: '24:00' }],
    ['a factor under 1.5', { factor: 1.49 }],
    ['a factor above 10', { factor: 10.01 }],
    ['a missing switch', { problems: undefined }],
  ])('refuses %s', async (_name, change) => {
    expect((await save({ ...settings, ...change }, 'key-a')).status).toBe(400);
    expect(channels[0].additionalSettings).toBe('[]');
  });

  it('knows no channel of another organization', async () => {
    expect(
      await save({ ...settings, channel: 'chat-b' }, 'key-a')
    ).toMatchObject({ status: 404, body: { code: 'channel_not_found' } });
    expect(channels.every((p) => p.additionalSettings === '[]')).toBe(true);
  });

  it('sends a test to the saved channel', async () => {
    expect(await test('key-a')).toMatchObject({
      status: 404,
      body: { code: 'channel_not_found' },
    });
    expect(sendNotification).not.toHaveBeenCalled();

    await save(settings, 'key-a');
    expect(await test('key-a')).toEqual({ status: 201, body: { sent: true } });
    expect(sendNotification).toHaveBeenCalledTimes(1);
    expect(sendNotification.mock.calls[0].slice(0, 2)).toEqual([
      'org-a',
      'chat-a',
    ]);
  });

  it.each([
    ['notification_failed', 503, new Error('https://api/bot1:secret failed')],
    ['notification_unknown', 503, new UnknownOutcome('chat', 'secret')],
    [
      'notification_refused',
      400,
      new HttpException({ code: 'notification_refused', message: 'No' }, 400),
    ],
  ])('answers a test with %s', async (code, status, err) => {
    jest.spyOn(console, 'error').mockImplementation();
    await save(settings, 'key-a');
    sendNotification.mockRejectedValue(err);

    const answer = await test('key-a');
    expect(answer).toMatchObject({ status, body: { code } });
    expect(JSON.stringify(answer.body)).not.toContain('secret');
  });

  it('lets an app of a member read them only', async () => {
    await save(settings, 'key-a');
    const before = channels[0].additionalSettings;

    expect((await read('pos_USER')).body).toMatchObject(settings);
    expect(
      (await save({ ...settings, channel: null }, 'pos_USER')).status
    ).toBe(402);
    expect((await test('pos_USER')).status).toBe(402);
    expect(channels[0].additionalSettings).toBe(before);
    expect(sendNotification).not.toHaveBeenCalled();
  });

  it('lets an app of an admin change and test them', async () => {
    expect((await save(settings, 'pos_ADMIN')).status).toBe(200);
    expect((await test('pos_ADMIN')).status).toBe(201);
  });

  it('still lists the notifications of the panel', async () => {
    expect(await call('GET', '?page=2', 'key-a')).toEqual({
      status: 200,
      body: { notifications: [] },
    });
    expect(getNotificationsPaginated).toHaveBeenCalledWith('org-a', 2);
  });
});
