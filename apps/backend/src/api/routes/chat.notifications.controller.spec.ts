import 'reflect-metadata';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { SettingsController } from '@gitroom/backend/api/routes/settings.controller';
import { PoliciesGuard } from '@gitroom/backend/services/auth/permissions/permissions.guard';
import { PermissionsService } from '@gitroom/backend/services/auth/permissions/permissions.service';
import { AiSettingsService } from '@gitroom/nestjs-libraries/database/prisma/ai-settings/ai-settings.service';
import { ChatNotificationsService } from '@gitroom/nestjs-libraries/database/prisma/notifications/chat-notifications.service';
import { OrganizationService } from '@gitroom/nestjs-libraries/database/prisma/organizations/organization.service';
import { SubscriptionService } from '@gitroom/nestjs-libraries/database/prisma/subscriptions/subscription.service';
import { PostsService } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.service';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import { WebhooksService } from '@gitroom/nestjs-libraries/database/prisma/webhooks/webhooks.service';

jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/ai-settings/ai-settings.service',
  () => ({ AiSettingsService: class {} })
);
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/notifications/chat-notifications.service',
  () => ({ ChatNotificationsService: class {} })
);
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/organizations/organization.service',
  () => ({ OrganizationService: class {} })
);
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/subscriptions/subscription.service',
  () => ({ SubscriptionService: class {} })
);
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/posts/posts.service',
  () => ({ PostsService: class {} })
);
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service',
  () => ({ IntegrationService: class {} })
);
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/webhooks/webhooks.service',
  () => ({ WebhooksService: class {} })
);

describe('the notifications in a chat', () => {
  const env = { ...process.env };
  let app: INestApplication;
  let base: string;
  const chat = { get: jest.fn(), save: jest.fn(), test: jest.fn() };

  const start = async (role: 'USER' | 'ADMIN') => {
    const moduleRef = await Test.createTestingModule({
      controllers: [SettingsController],
      providers: [
        PermissionsService,
        { provide: APP_GUARD, useClass: PoliciesGuard },
        { provide: ChatNotificationsService, useValue: chat },
        ...[
          AiSettingsService,
          OrganizationService,
          SubscriptionService,
          PostsService,
          IntegrationService,
          WebhooksService,
        ].map((provide) => ({ provide, useValue: {} })),
      ],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.use((req: any, _res: any, next: () => void) => {
      req.org = { id: 'org-1', createdAt: new Date(), users: [{ role }] };
      next();
    });
    app.useGlobalPipes(new ValidationPipe({ transform: true }));
    await app.listen(0);
    base = `${await app.getUrl()}`.replace('[::1]', 'localhost');
  };

  const call = (method: string, path = '', body?: object) =>
    fetch(`${base}/settings/notifications${path}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });

  const settings = {
    channel: 'channel-1',
    report: true,
    time: '22:30',
    takeoff: true,
    factor: 2.5,
    slowStart: false,
    emptyDays: true,
    problems: true,
  };

  beforeEach(() => {
    delete process.env.STRIPE_PUBLISHABLE_KEY;
    jest.clearAllMocks();
    chat.get.mockResolvedValue({ channel: null });
    chat.save.mockResolvedValue({ channel: 'channel-1' });
    chat.test.mockResolvedValue({ sent: true });
  });

  afterEach(async () => {
    await app.close();
    process.env = { ...env };
  });

  it('shows every member the settings, only an admin changes and tests them', async () => {
    await start('USER');

    expect(await (await call('GET')).json()).toEqual({ channel: null });
    expect(chat.get).toHaveBeenCalledWith('org-1');
    expect((await call('PUT', '', settings)).ok).toBe(false);
    expect((await call('POST', '/test')).ok).toBe(false);
    expect(chat.save).not.toHaveBeenCalled();
    expect(chat.test).not.toHaveBeenCalled();
  });

  it('saves and tests them for the organization of an admin', async () => {
    await start('ADMIN');

    expect((await call('PUT', '', settings)).status).toBe(200);
    expect(chat.save).toHaveBeenCalledWith('org-1', settings);
    expect((await call('PUT', '', { ...settings, channel: null })).status).toBe(
      200
    );
    expect(await (await call('POST', '/test')).json()).toEqual({ sent: true });
    expect(chat.test).toHaveBeenCalledWith('org-1');
  });

  it.each([
    ['a time without its zero', { time: '9:30' }],
    ['an hour that is not there', { time: '24:00' }],
    ['a minute that is not there', { time: '22:60' }],
    ['text after the time', { time: '22:30\n' }],
    ['no time', { time: undefined }],
    ['a factor under 1.5', { factor: 1.49 }],
    ['a factor above 10', { factor: 10.01 }],
    ['a factor that is a text', { factor: '2' }],
    ['a switch that is a text', { report: 'yes' }],
    ['a missing switch', { problems: undefined }],
    ['a channel that is no text', { channel: { not: 'x' } }],
  ])('refuses %s', async (_name, change) => {
    await start('ADMIN');

    expect((await call('PUT', '', { ...settings, ...change })).status).toBe(
      400
    );
    expect(chat.save).not.toHaveBeenCalled();
  });

  it.each([1.5, 10])('takes the factor %s', async (factor) => {
    await start('ADMIN');
    expect((await call('PUT', '', { ...settings, factor })).status).toBe(200);
  });
});
