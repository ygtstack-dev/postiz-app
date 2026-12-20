import 'reflect-metadata';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { MediaController } from '@gitroom/backend/api/routes/media.controller';
import { PoliciesGuard } from '@gitroom/backend/services/auth/permissions/permissions.guard';
import { PermissionsService } from '@gitroom/backend/services/auth/permissions/permissions.service';
import { MediaService } from '@gitroom/nestjs-libraries/database/prisma/media/media.service';
import { SubscriptionService } from '@gitroom/nestjs-libraries/database/prisma/subscriptions/subscription.service';
import { PostsService } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.service';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import { WebhooksService } from '@gitroom/nestjs-libraries/database/prisma/webhooks/webhooks.service';

jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/media/media.service',
  () => ({
    MediaService: class {},
  })
);
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/subscriptions/subscription.service',
  () => ({ SubscriptionService: class {} })
);
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/posts/posts.service',
  () => ({
    PostsService: class {},
  })
);
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service',
  () => ({ IntegrationService: class {} })
);
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/webhooks/webhooks.service',
  () => ({ WebhooksService: class {} })
);
jest.mock('@gitroom/nestjs-libraries/upload/upload.factory', () => ({
  UploadFactory: { createStorage: () => ({}) },
}));
jest.mock('@gitroom/nestjs-libraries/upload/r2.uploader', () => ({
  __esModule: true,
  default: jest.fn(),
}));
jest.mock('@gitroom/nestjs-libraries/upload/multer.stream.engine', () => ({
  streamUploadOptions: () => ({}),
}));

describe('PUT /media/cleanup', () => {
  const stripeKey = process.env.STRIPE_PUBLISHABLE_KEY;
  let app: INestApplication;
  let base: string;
  const saveCleanup = jest.fn();

  const start = async (role: 'USER' | 'ADMIN' | 'SUPERADMIN') => {
    saveCleanup.mockReset().mockResolvedValue({ enabled: true, days: 5 });
    const moduleRef = await Test.createTestingModule({
      controllers: [MediaController],
      providers: [
        PermissionsService,
        { provide: APP_GUARD, useClass: PoliciesGuard },
        { provide: MediaService, useValue: { saveCleanup } },
        ...[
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

  const save = () =>
    fetch(`${base}/media/cleanup`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true, days: 5 }),
    });

  beforeEach(() => {
    delete process.env.STRIPE_PUBLISHABLE_KEY;
  });

  afterEach(async () => {
    process.env.STRIPE_PUBLISHABLE_KEY = stripeKey;
    await app?.close();
  });

  it('refuses a team member who is not an admin and saves nothing', async () => {
    await start('USER');

    const res = await save();

    expect(res.status).toBe(402);
    expect(saveCleanup).not.toHaveBeenCalled();
  });

  it('saves the choice of an admin for the organization', async () => {
    await start('ADMIN');

    const res = await save();

    expect(res.status).toBe(200);
    expect(saveCleanup).toHaveBeenCalledWith('org-1', {
      enabled: true,
      days: 5,
    });
  });
});
