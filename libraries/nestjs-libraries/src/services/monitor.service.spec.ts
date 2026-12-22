import { MonitorService } from '@gitroom/nestjs-libraries/services/monitor.service';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import { statfs } from 'fs/promises';

jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/posts/posts.service',
  () => ({ PostsService: class {} })
);
jest.mock('@gitroom/nestjs-libraries/integrations/integration.manager', () => ({
  socialIntegrationList: [
    { identifier: 'youtube' },
    { identifier: 'instagram-standalone' },
  ],
}));
jest.mock('@gitroom/nestjs-libraries/redis/redis.service', () => ({
  ioRedis: { ping: jest.fn() },
}));
jest.mock('@gitroom/nestjs-libraries/upload/chunked.upload', () => ({
  KEEP_FREE: 5 * 1024 * 1024 * 1024,
}));
jest.mock('fs/promises', () => ({ statfs: jest.fn() }));

describe('MonitorService', () => {
  const storage = process.env.STORAGE_PROVIDER;
  const directory = process.env.UPLOAD_DIRECTORY;

  const setup = (
    options: { overdue?: any; pollers?: any; free?: number; ping?: any } = {}
  ) => {
    (ioRedis.ping as jest.Mock)
      .mockReset()
      .mockImplementation(options.ping || (async () => 'PONG'));
    (statfs as unknown as jest.Mock).mockReset().mockResolvedValue({
      bavail: options.free ?? 100 * 1024 * 1024,
      bsize: 1024,
    });
    const describeTaskQueue = jest.fn(
      options.pollers || (async () => ({ pollers: [{ identity: 'worker' }] }))
    );
    const countOverduePosts = jest.fn(options.overdue || (async () => 0));
    const service = new MonitorService(
      { countOverduePosts } as any,
      {
        client: {
          getRawClient: () => ({ workflowService: { describeTaskQueue } }),
        },
      } as any
    );
    return { service, describeTaskQueue, countOverduePosts };
  };

  beforeEach(() => {
    process.env.STORAGE_PROVIDER = 'local';
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    process.env.STORAGE_PROVIDER = storage;
    process.env.UPLOAD_DIRECTORY = directory;
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  const ok = {
    database: 'ok',
    redis: 'ok',
    workers: 'ok',
    disk: 'ok',
    posts: 'ok',
  };

  it('is healthy when everything answers', async () => {
    expect(await setup().service.health()).toEqual({
      status: 'ok',
      checks: ok,
    });
  });

  it.each([
    [
      'redis',
      { ping: async () => Promise.reject(new Error('down')) },
      ['redis'],
    ],
    ['the worker', { pollers: async () => ({ pollers: [] }) }, ['workers']],
    ['the disk', { free: 1024 }, ['disk']],
    ['a post that is late', { overdue: async () => 2 }, ['posts']],
    [
      'the database',
      { overdue: async () => Promise.reject(new Error('secret host')) },
      ['database', 'posts'],
    ],
  ])('names %s and nothing else about it', async (_name, options, failed) => {
    const health = await setup(options).service.health();

    expect(health).toEqual({
      status: 'error',
      checks: {
        ...ok,
        ...Object.fromEntries(failed.map((check) => [check, 'error'])),
      },
    });
    expect(JSON.stringify(health)).not.toContain('secret host');
  });

  it('does not wait for a dependency that never answers', async () => {
    jest.useFakeTimers();
    const { service } = setup({ ping: () => new Promise(() => undefined) });

    const health = service.health();
    await jest.advanceTimersByTimeAsync(5000);

    expect((await health).checks.redis).toBe('error');
  });

  it('looks at the disk of a folder that is made by the first upload', async () => {
    process.env.UPLOAD_DIRECTORY = '/data/uploads';
    const { service } = setup();
    (statfs as unknown as jest.Mock).mockImplementation(
      async (path: string) => {
        if (path !== '/') {
          throw Object.assign(new Error('no such folder'), { code: 'ENOENT' });
        }
        return { bavail: 100 * 1024 * 1024, bsize: 1024 };
      }
    );

    expect((await service.health()).checks.disk).toBe('ok');
  });

  it('has no disk to watch with a cloud storage', async () => {
    process.env.STORAGE_PROVIDER = 'cloudflare';
    expect((await setup({ free: 0 }).service.health()).checks.disk).toBe('ok');
    expect(statfs).not.toHaveBeenCalled();
  });

  it('answers the requests of a short time from one look', async () => {
    const { service, countOverduePosts } = setup();

    await Promise.all([service.health(), service.health()]);
    await service.health();

    expect(countOverduePosts).toHaveBeenCalledTimes(1);
  });

  it('knows whether a queue has a worker, and only the real queues', async () => {
    const { service, describeTaskQueue } = setup();
    expect(await service.queue('main')).toBe(true);
    expect(await service.queue('instagram')).toBe(true);
    expect(await service.queue('email-bulk')).toBe(true);
    expect(await service.queue('anything')).toBeNull();
    expect(describeTaskQueue).toHaveBeenCalledTimes(3);

    expect(
      await setup({ pollers: async () => ({}) }).service.queue('main')
    ).toBe(false);
  });
});
