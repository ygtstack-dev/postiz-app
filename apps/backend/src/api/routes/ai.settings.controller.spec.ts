import 'reflect-metadata';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { SettingsController } from '@gitroom/backend/api/routes/settings.controller';
import { CopilotController } from '@gitroom/backend/api/routes/copilot.controller';
import { PoliciesGuard } from '@gitroom/backend/services/auth/permissions/permissions.guard';
import { PermissionsService } from '@gitroom/backend/services/auth/permissions/permissions.service';
import { AiSettingsService } from '@gitroom/nestjs-libraries/database/prisma/ai-settings/ai-settings.service';
import { OrganizationService } from '@gitroom/nestjs-libraries/database/prisma/organizations/organization.service';
import { SubscriptionService } from '@gitroom/nestjs-libraries/database/prisma/subscriptions/subscription.service';
import { PostsService } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.service';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import { WebhooksService } from '@gitroom/nestjs-libraries/database/prisma/webhooks/webhooks.service';
import { MastraService } from '@gitroom/nestjs-libraries/chat/mastra.service';
import { ChatNotificationsService } from '@gitroom/nestjs-libraries/database/prisma/notifications/chat-notifications.service';

jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/ai-settings/ai-settings.service',
  () => ({ AiSettingsService: class {} })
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
jest.mock('@gitroom/nestjs-libraries/chat/mastra.service', () => ({
  MastraService: class {},
}));
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/notifications/chat-notifications.service',
  () => ({ ChatNotificationsService: class {} })
);
jest.mock('@mastra/core/di', () => ({ RequestContext: Map }));

const mockGetLocalAgents = jest.fn((_options: any) => ({ postiz: {} }));
jest.mock('@ag-ui/mastra', () => ({
  MastraAgent: {
    getLocalAgents: (options: any) => mockGetLocalAgents(options),
  },
}));

const mockEndpoint = jest.fn();
jest.mock('@copilotkit/runtime', () => ({
  CopilotRuntime: class {},
  OpenAIAdapter: class {
    name = 'OpenAIAdapter';
  },
  ExperimentalEmptyAdapter: class {
    name = 'EmptyAdapter';
  },
  copilotRuntimeNodeHttpEndpoint: (options: any) => {
    mockEndpoint(options);
    return (_req: any, res: any) => res.status(200).json({ answered: true });
  },
}));

describe('the assistant with the key of an organization', () => {
  const env = { ...process.env };
  let app: INestApplication;
  let base: string;
  const claude = { modelId: 'claude-opus-5-6' };
  const ai = {
    get: jest.fn(),
    save: jest.fn(),
    removeKey: jest.fn(),
    languageModel: jest.fn(),
  };

  const start = async (role: 'USER' | 'ADMIN' | 'SUPERADMIN' = 'USER') => {
    const moduleRef = await Test.createTestingModule({
      controllers: [SettingsController, CopilotController],
      providers: [
        PermissionsService,
        { provide: APP_GUARD, useClass: PoliciesGuard },
        { provide: AiSettingsService, useValue: ai },
        { provide: MastraService, useValue: { mastra: async () => ({}) } },
        ...[
          OrganizationService,
          SubscriptionService,
          PostsService,
          IntegrationService,
          WebhooksService,
          ChatNotificationsService,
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

  const call = (method: string, path: string, body?: object) =>
    fetch(`${base}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });

  beforeEach(() => {
    delete process.env.STRIPE_PUBLISHABLE_KEY;
    delete process.env.OPENAI_API_KEY;
    jest.clearAllMocks();
    ai.get.mockResolvedValue({ hasKey: true });
    ai.save.mockResolvedValue({ hasKey: true });
    ai.removeKey.mockResolvedValue({ hasKey: false });
    ai.languageModel.mockResolvedValue(claude);
  });

  afterEach(async () => {
    await app.close();
    process.env = { ...env };
  });

  const settings = {
    apiKey: '  key-from-the-console ',
    model: 'claude-opus-5-6',
    monthlyLimit: 20,
  };

  it('shows every member the settings, only an admin changes them', async () => {
    await start('USER');

    expect(await (await call('GET', '/settings/ai')).json()).toEqual({
      hasKey: true,
    });
    expect((await call('PUT', '/settings/ai', settings)).ok).toBe(false);
    expect((await call('DELETE', '/settings/ai')).ok).toBe(false);
    expect(ai.save).not.toHaveBeenCalled();
    expect(ai.removeKey).not.toHaveBeenCalled();
  });

  it('saves and removes the key of the organization of an admin', async () => {
    await start('ADMIN');

    expect((await call('PUT', '/settings/ai', settings)).status).toBe(200);
    expect(ai.save).toHaveBeenCalledWith('org-1', {
      ...settings,
      apiKey: 'key-from-the-console',
    });
    expect((await call('DELETE', '/settings/ai')).status).toBe(200);
    expect(ai.removeKey).toHaveBeenCalledWith('org-1');
  });

  it.each([
    ['a model that is not offered', { model: 'claude-1' }],
    ['no limit', { monthlyLimit: undefined }],
    ['a limit of nothing', { monthlyLimit: 0 }],
    ['a limit above 1000 dollars', { monthlyLimit: 1001 }],
    ['a limit with cents', { monthlyLimit: 1.5 }],
    ['a key with a line break', { apiKey: 'one\ntwo' }],
  ])('refuses %s', async (_name, change) => {
    await start('ADMIN');

    expect(
      (await call('PUT', '/settings/ai', { ...settings, ...change })).status
    ).toBe(400);
    expect(ai.save).not.toHaveBeenCalled();
  });

  it.each(['/copilot/agent', '/copilot/chat'])(
    'answers at once when no key is set (%s)',
    async (path) => {
      ai.languageModel.mockResolvedValue(undefined);
      await start();

      const response = await call('POST', path, {});

      expect(response.status).toBe(400);
      expect((await response.json()).code).toBe('ai_not_configured');
      expect(mockEndpoint).not.toHaveBeenCalled();
    }
  );

  const context = () =>
    Object.fromEntries(mockGetLocalAgents.mock.calls[0][0].requestContext);

  it('gives the assistant the model of the chat and the tools of the own key', async () => {
    await start();

    const response = await call('POST', '/copilot/agent', {
      body: { forwardedProps: { model: 'claude-haiku-5-5' } },
    });

    expect(response.status).toBe(200);
    expect(response.headers.get('x-accel-buffering')).toBe('no');
    expect(context()).toMatchObject({
      ui: 'true',
      ownKey: 'true',
      model: 'claude-haiku-5-5',
    });
  });

  it('keeps the assistant as it was with the key of the server', async () => {
    process.env.OPENAI_API_KEY = 'of-the-server';
    ai.languageModel.mockResolvedValue(undefined);
    await start();

    await call('POST', '/copilot/agent', {
      body: { forwardedProps: { model: { not: 'a name' } } },
    });
    await call('POST', '/copilot/chat', {});

    expect(context()).not.toHaveProperty('ownKey');
    expect(context()).not.toHaveProperty('model');
    expect(mockEndpoint.mock.calls[1][0].serviceAdapter.name).toBe(
      'OpenAIAdapter'
    );
  });

  it('writes in the post editor with the model of the organization', async () => {
    await start();

    await call('POST', '/copilot/chat', {});

    const { serviceAdapter } = mockEndpoint.mock.calls[0][0];
    // the runtime takes no model from an adapter with this name
    expect(serviceAdapter.name).not.toBe('EmptyAdapter');
    expect(serviceAdapter.getLanguageModel()).toBe(claude);
  });
});
