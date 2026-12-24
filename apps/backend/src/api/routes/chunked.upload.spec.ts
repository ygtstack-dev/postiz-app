import 'reflect-metadata';
import { createHash, randomBytes } from 'crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  INestApplication,
  MiddlewareConsumer,
  Module,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { MediaController } from '@gitroom/backend/api/routes/media.controller';
import { PublicIntegrationsController } from '@gitroom/backend/public-api/routes/v1/public.integrations.controller';
import { PublicAuthMiddleware } from '@gitroom/backend/services/auth/public.auth.middleware';
import { MediaService } from '@gitroom/nestjs-libraries/database/prisma/media/media.service';
import { MediaRepository } from '@gitroom/nestjs-libraries/database/prisma/media/media.repository';
import { OrganizationService } from '@gitroom/nestjs-libraries/database/prisma/organizations/organization.service';
import { OAuthService } from '@gitroom/nestjs-libraries/database/prisma/oauth/oauth.service';

jest.mock(
  'file-type',
  () => ({
    fileTypeFromBuffer: async (bytes: Buffer) =>
      bytes.subarray(4, 8).toString() === 'ftyp'
        ? { mime: 'video/mp4', ext: 'mp4' }
        : undefined,
  }),
  { virtual: true }
);
const mockRedis = new Map<string, any>();
jest.mock('@gitroom/nestjs-libraries/redis/redis.service', () => ({
  ioRedis: {
    set: async (key: string, value: string) => mockRedis.set(key, value),
    get: async (key: string) => mockRedis.get(key) ?? null,
    del: async (...keys: string[]) =>
      keys.filter((key) => mockRedis.delete(key)).length,
    expire: async (key: string) => Number(mockRedis.has(key)),
    hset: async (key: string, field: string, value: string) =>
      mockRedis.set(key, { ...mockRedis.get(key), [field]: value }),
    hget: async (key: string, field: string) =>
      mockRedis.get(key)?.[field] ?? null,
    hgetall: async (key: string) => ({ ...mockRedis.get(key) }),
    hdel: async (key: string, ...fields: string[]) => {
      const hash = { ...mockRedis.get(key) };
      fields.forEach((field) => delete hash[field]);
      mockRedis.set(key, hash);
      return fields.length;
    },
  },
}));

jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/media/media.repository',
  () => ({ MediaRepository: class {} })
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
  '@gitroom/nestjs-libraries/database/prisma/notifications/notification.service',
  () => ({ NotificationService: class {} })
);
jest.mock('@gitroom/nestjs-libraries/chat/ai.texts.service', () => ({
  AiTextsService: class {},
}));
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/ai-settings/ai-settings.service',
  () => ({ AiSettingsService: class {} })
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
  '@gitroom/nestjs-libraries/database/prisma/sets/sets.service',
  () => ({
    SetsService: class {},
  })
);
jest.mock('@gitroom/nestjs-libraries/openai/openai.service', () => ({
  OpenaiService: class {},
}));
jest.mock('@gitroom/nestjs-libraries/videos/video.manager', () => ({
  VideoManager: class {},
}));
jest.mock('@gitroom/nestjs-libraries/chat/validation.schemas.helper', () => ({
  getValidationSchemas: jest.fn(),
}));
jest.mock('@gitroom/nestjs-libraries/upload/r2.uploader', () => ({
  __esModule: true,
  default: jest.fn((_endpoint: string, _req: any, res: any) =>
    res.status(404).end()
  ),
}));
jest.mock('@gitroom/nestjs-libraries/upload/multer.stream.engine', () => ({
  streamUploadOptions: () => ({}),
}));
jest.mock(
  '@gitroom/backend/services/auth/permissions/permissions.service',
  () => ({ PermissionsService: class {} })
);

jest.mock('@gitroom/helpers/utils/timer', () => ({
  timer: () => new Promise(() => {}),
}));

const MB = 1024 * 1024;
const sha256 = (bytes: Buffer) =>
  createHash('sha256').update(bytes).digest('hex');

// a real server on a busy machine needs more than the 5 seconds of Jest
jest.setTimeout(30000);

describe.each([
  ['the public API', '/public/v1/upload/chunked'],
  ['the dashboard', '/media/chunked'],
])('Chunked upload over HTTP in %s', (_name, path) => {
  const env = {
    STORAGE_PROVIDER: process.env.STORAGE_PROVIDER,
    UPLOAD_DIRECTORY: process.env.UPLOAD_DIRECTORY,
    FRONTEND_URL: process.env.FRONTEND_URL,
  };
  let app: INestApplication;
  let base: string;
  let uploads: string;
  let file: Buffer;
  const saveFile = jest.fn();

  beforeEach(async () => {
    uploads = mkdtempSync(join(tmpdir(), 'chunked-http-'));
    process.env.STORAGE_PROVIDER = 'local';
    process.env.UPLOAD_DIRECTORY = uploads;
    process.env.FRONTEND_URL = 'https://app.example';
    file = randomBytes(9 * MB);
    file.write('ftyp', 4);
    mockRedis.clear();
    saveFile
      .mockReset()
      .mockImplementation(async (org, name, url, originalName) => ({
        id: `media-${org}`,
        name,
        path: url,
        originalName: originalName || null,
      }));

    const organizations = {
      getOrgByApiKey: async (key: string) =>
        key.startsWith('key-') ? { id: key.replace('key-', 'org-') } : null,
    };
    @Module({
      controllers: [MediaController, PublicIntegrationsController],
      providers: [
        PublicAuthMiddleware,
        { provide: OrganizationService, useValue: organizations },
        { provide: OAuthService, useValue: {} },
        {
          provide: MediaService,
          useValue: new MediaService(
            { saveFile } as unknown as MediaRepository,
            {} as any,
            {} as any,
            {} as any,
            {} as any
          ),
        },
      ],
    })
    class TestModule {
      configure(consumer: MiddlewareConsumer) {
        consumer
          .apply(PublicAuthMiddleware)
          .forRoutes(MediaController, PublicIntegrationsController);
      }
    }
    const moduleRef = await Test.createTestingModule({ imports: [TestModule] })
      .useMocker(() => ({}))
      .compile();
    app = moduleRef.createNestApplication({ logger: false, rawBody: true });
    app.useGlobalPipes(new ValidationPipe({ transform: true }));
    await app.listen(0);
    base = `${await app.getUrl()}`.replace('[::1]', 'localhost') + path;
  });

  afterEach(async () => {
    await app?.close();
    Object.entries(env).forEach(([key, value]) => {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    });
    rmSync(uploads, { recursive: true, force: true });
  });

  const json = (url: string, method: string, body?: object, key = 'key-a') =>
    fetch(`${base}${url}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(key ? { Authorization: key } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  const put = (id: string, part: number, bytes: Buffer, key = 'key-a') =>
    fetch(`${base}/${id}/${part}?sha256=${sha256(bytes)}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/octet-stream',
        ...(key ? { Authorization: key } : {}),
      },
      body: new Uint8Array(bytes),
    });
  const library = (directory = uploads): string[] =>
    readdirSync(directory, { withFileTypes: true }).flatMap((entry) =>
      entry.isDirectory()
        ? library(join(directory, entry.name))
        : entry.name.endsWith('.mp4')
        ? [join(directory, entry.name)]
        : []
    );

  it('uploads a file in parts and answers the saved media with its SHA-256', async () => {
    const created = await json('', 'POST', {
      size: file.length,
      name: 'Bölüm 1.mp4',
    });
    expect(created.status).toBe(201);
    const { id, partSize, parts } = await created.json();
    expect(parts).toBe(2);

    const first = await put(id, 1, file.subarray(0, partSize));
    expect(first.status).toBe(200);
    expect(first.headers.get('etag')).toBe(
      `"${sha256(file.subarray(0, partSize))}"`
    );
    expect(await (await json(`/${id}`, 'GET')).json()).toMatchObject({
      received: [1],
      missing: [2],
    });
    const early = await json(`/${id}/complete`, 'POST', {});
    expect(early.status).toBe(400);
    expect(await early.json()).toMatchObject({ missing: [2] });

    await put(id, 2, file.subarray(partSize));
    const done = await json(`/${id}/complete`, 'POST', {
      sha256: sha256(file),
    });

    expect(done.status).toBe(201);
    expect(await done.json()).toMatchObject({
      id: 'media-org-a',
      originalName: 'Bölüm 1.mp4',
      sha256: sha256(file),
      size: file.length,
    });
    expect(sha256(readFileSync(library()[0]))).toBe(sha256(file));
  });

  it('answers 401 without a key and 404 to another organization', async () => {
    const { id, partSize } = await (
      await json('', 'POST', { size: file.length })
    ).json();
    const first = file.subarray(0, partSize);

    const open = await Promise.all([
      json('', 'POST', { size: 10 }, ''),
      json(`/${id}`, 'GET', undefined, ''),
      put(id, 1, first, ''),
      json(`/${id}/complete`, 'POST', {}, ''),
      json(`/${id}`, 'DELETE', undefined, ''),
    ]);
    expect(open.map((res) => res.status)).toEqual([401, 401, 401, 401, 401]);

    const other = await Promise.all([
      json(`/${id}`, 'GET', undefined, 'key-b'),
      put(id, 1, first, 'key-b'),
      json(`/${id}/complete`, 'POST', {}, 'key-b'),
      json(`/${id}`, 'DELETE', undefined, 'key-b'),
    ]);
    expect(other.map((res) => res.status)).toEqual([404, 404, 404, 404]);
    expect(await (await json(`/${id}`, 'GET')).json()).toMatchObject({
      received: [],
    });
  });

  it('refuses a size, a part number or a SHA-256 that is not one', async () => {
    expect((await json('', 'POST', { size: 0 })).status).toBe(400);
    expect((await json('', 'POST', { size: '9' })).status).toBe(400);
    const { id } = await (await json('', 'POST', { size: file.length })).json();

    const statuses = await Promise.all(
      [
        `/${id}/one?sha256=${sha256(file)}`,
        `/${id}/1`,
        `/${id}/1?sha256=x`,
      ].map(
        async (url) =>
          (
            await fetch(`${base}${url}`, {
              method: 'PUT',
              headers: {
                Authorization: 'key-a',
                'Content-Type': 'application/octet-stream',
              },
              body: 'bytes',
            })
          ).status
      )
    );
    expect(statuses).toEqual([400, 400, 400]);
  });

  it('says how to send a part whose body another parser took', async () => {
    const { id } = await (await json('', 'POST', { size: 2 })).json();

    const res = await fetch(
      `${base}/${id}/1?sha256=${sha256(Buffer.from('{}'))}`,
      {
        method: 'PUT',
        headers: { Authorization: 'key-a', 'Content-Type': 'application/json' },
        body: '{}',
      }
    );

    expect(res.status).toBe(415);
    expect((await res.json()).message).toContain('application/octet-stream');
  });

  it('removes an upload that is given up', async () => {
    const { id } = await (await json('', 'POST', { size: file.length })).json();

    expect((await json(`/${id}`, 'DELETE')).status).toBe(200);
    expect((await json(`/${id}`, 'GET')).status).toBe(404);
    expect(readdirSync(join(uploads, '.chunks'))).toEqual([]);
  });

  it('says that only the local storage takes parts', async () => {
    const service = app.get(MediaService) as any;
    service.chunkedUpload = null;

    const res = await json('', 'POST', { size: file.length });

    expect(res.status).toBe(400);
    expect((await res.json()).message).toContain('local storage');
  });
});
