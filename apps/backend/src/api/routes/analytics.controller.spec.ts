import 'reflect-metadata';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AnalyticsController } from '@gitroom/backend/api/routes/analytics.controller';
import { PostsService } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.service';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import { PostMetricsService } from '@gitroom/nestjs-libraries/database/prisma/post-metrics/post-metrics.service';

jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/posts/posts.service',
  () => ({ PostsService: class {} })
);
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service',
  () => ({ IntegrationService: class {} })
);
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/post-metrics/post-metrics.service',
  () => ({ PostMetricsService: class {} })
);

describe('the routes of the analytics', () => {
  let app: INestApplication;
  let base: string;
  const channels = {
    checkAnalytics: jest.fn(),
    viewerCountries: jest.fn(),
    viewerSources: jest.fn(),
  };
  const posts = { checkPostAnalytics: jest.fn() };
  const metrics = { history: jest.fn(), moments: jest.fn() };
  const all = { ...channels, ...posts, ...metrics };

  beforeEach(async () => {
    for (const mock of Object.values(all)) {
      mock.mockReset().mockResolvedValue({ done: true });
    }
    const moduleRef = await Test.createTestingModule({
      controllers: [AnalyticsController],
      providers: [
        { provide: IntegrationService, useValue: channels },
        { provide: PostsService, useValue: posts },
        { provide: PostMetricsService, useValue: metrics },
      ],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.use((req: any, _res: any, next: () => void) => {
      req.org = { id: 'org-1' };
      next();
    });
    app.useGlobalPipes(new ValidationPipe({ transform: true }));
    await app.listen(0);
    base = `${await app.getUrl()}`.replace('[::1]', 'localhost');
  });

  afterEach(async () => {
    await app.close();
  });

  it.each([
    ['/post/post-1/moments', 'moments', ['org-1', 'post-1']],
    ['/post/post-1/history', 'history', ['org-1', 'post-1']],
    ['/post/post-1?date=7', 'checkPostAnalytics', ['org-1', 'post-1', 7]],
    ['/channel-1/countries', 'viewerCountries', ['org-1', 'channel-1']],
    ['/channel-1/sources', 'viewerSources', ['org-1', 'channel-1']],
    [
      '/channel-1?date=7',
      'checkAnalytics',
      [{ id: 'org-1' }, 'channel-1', '7'],
    ],
  ])('%s reaches %s only', async (path, method, parameters) => {
    expect((await fetch(`${base}/analytics${path}`)).status).toBe(200);

    for (const [name, mock] of Object.entries(all)) {
      expect(mock.mock.calls).toEqual(name === method ? [parameters] : []);
    }
  });
});
