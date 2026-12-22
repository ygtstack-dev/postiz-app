import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import { PostMetricsService } from '@gitroom/nestjs-libraries/database/prisma/post-metrics/post-metrics.service';

jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/posts/posts.service',
  () => ({ PostsService: class {} })
);

jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service',
  () => ({ IntegrationService: class {} })
);
jest.mock('isomorphic-dompurify', () => ({
  __esModule: true,
  default: { addHook: jest.fn(), sanitize: (value: string) => value },
}));

describe('PostMetricsService', () => {
  const now = new Date('2026-12-22T12:00:00.000Z');
  const hoursAgo = (hours: number) =>
    new Date(now.getTime() - hours * 60 * 60 * 1000);

  type Row = {
    postId: string;
    hours: number;
    metrics: string;
    createdAt: Date;
  };

  const setup = (
    options: {
      posts?: Record<string, any>[];
      rows?: Row[];
      channel?: Record<string, any> | null;
      analytics?: jest.Mock;
    } = {}
  ) => {
    const posts = (options.posts || []).map((post, index) => ({
      id: `post-${index}`,
      organizationId: 'org-1',
      integrationId: 'channel-1',
      content: `<p>Episode ${index}</p>`,
      image: '[]',
      releaseURL: 'https://platform/1',
      publishedAt: null as Date | null,
      ...post,
    }));
    const rows = options.rows || [];
    const repository = {
      getPublishedAround: jest.fn(async () => posts),
      getCaptured: jest.fn(async (ids: string[]) =>
        rows.filter((row) => ids.includes(row.postId))
      ),
      save: jest.fn(async (row: any) => {
        const old = rows.findIndex(
          (p) => p.postId === row.postId && p.hours === row.hours
        );
        rows.splice(old < 0 ? rows.length : old, 1, { ...row, createdAt: now });
      }),
      getPostRows: jest.fn(async (org: string, id: string) =>
        rows.filter((row) => org === 'org-1' && row.postId === id)
      ),
      getChannelRows: jest.fn(
        async (_org: string, _channel: string, hours: number) =>
          rows.filter((row) => row.hours === hours)
      ),
      getPosts: jest.fn(async (_org: string, ids: string[]) =>
        posts.filter((post: any) => ids.includes(post.id))
      ),
    };
    const checkPostAnalytics =
      options.analytics ||
      jest
        .fn()
        .mockResolvedValue([
          { key: 'views', label: 'Views', total: '120', data: [] },
        ]);
    const service = new PostMetricsService(
      repository as any,
      { checkPostAnalytics } as any,
      {
        getIntegrationById: jest.fn(async (org: string) =>
          org === 'org-1' && options.channel !== null
            ? { id: 'channel-1', ...options.channel }
            : null
        ),
      } as any
    );
    return { service, repository, rows, checkPostAnalytics };
  };

  const row = (postId: string, views: number, hours = 24): Row => ({
    postId,
    hours,
    metrics: JSON.stringify([{ key: 'views', label: 'Views', value: views }]),
    createdAt: now,
  });

  beforeEach(() => {
    jest.useFakeTimers({ now, doNotFake: ['nextTick', 'setImmediate'] });
  });

  afterEach(() => {
    (ioRedis as any).data.clear();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  describe('capture', () => {
    it.each([
      [5.9, null],
      [6, 6],
      [8, 6],
      [8.1, null],
      [24.5, 24],
      [26.5, null],
      [79, 72],
      [180, 168],
      [700, 672],
      [740, null],
    ])('of a post published %s hours ago is %s', async (age, hours) => {
      const { service, rows } = setup({
        posts: [{ publishDate: hoursAgo(age) }],
      });

      await service.capture();

      expect(rows.map((p) => p.hours)).toEqual(hours ? [hours] : []);
    });

    it('counts from the moment the platform published it', async () => {
      const { service, rows } = setup({
        posts: [{ publishDate: hoursAgo(9), publishedAt: hoursAgo(6.5) }],
      });

      await service.capture();

      expect(rows.map((p) => p.hours)).toEqual([6]);
    });

    it('keeps the numbers and never disturbs the channel', async () => {
      const { service, repository, checkPostAnalytics } = setup({
        posts: [{ publishDate: hoursAgo(24) }],
        analytics: jest.fn().mockResolvedValue([
          { key: 'views', label: 'Views', total: '120' },
          { key: 'average_watch_time_seconds', label: 'Avg', total: 41.5 },
          { key: 'audience_retention', label: 'Retention', curve: [] },
          { label: 'Rate', total: '0.45', data: [], ratio: true },
          { label: 'Text', total: 'n/a' },
        ]),
      });

      await service.capture();

      expect(checkPostAnalytics).toHaveBeenCalledWith(
        'org-1',
        'post-0',
        30,
        false,
        true
      );
      expect(repository.save).toHaveBeenCalledWith({
        organizationId: 'org-1',
        integrationId: 'channel-1',
        postId: 'post-0',
        hours: 24,
        metrics: JSON.stringify([
          { key: 'views', label: 'Views', value: 120 },
          { key: 'average_watch_time_seconds', label: 'Avg', value: 41.5 },
          { label: 'Rate', value: 0.45, ratio: true },
        ]),
      });
    });

    it('gives up on a post without numbers after three looks', async () => {
      const { service, rows, checkPostAnalytics } = setup({
        posts: [{ publishDate: hoursAgo(170) }],
        analytics: jest.fn().mockResolvedValue([]),
      });

      for (let hour = 0; hour < 5; hour++) {
        await service.capture();
      }

      expect(checkPostAnalytics).toHaveBeenCalledTimes(3);
      expect(rows).toEqual([]);
    });

    it('does not capture an age twice', async () => {
      const { service, checkPostAnalytics } = setup({
        posts: [{ publishDate: hoursAgo(24) }],
        rows: [row('post-0', 5)],
      });

      await service.capture();

      expect(checkPostAnalytics).not.toHaveBeenCalled();
    });

    it.each([
      ['no metrics', jest.fn().mockResolvedValue([])],
      ['a lost post', jest.fn().mockResolvedValue({ missing: true })],
      ['a failure', jest.fn().mockRejectedValue(new Error('away'))],
    ])(
      'stores nothing for %s, so the next hour tries again',
      async (_n, analytics) => {
        jest.spyOn(console, 'error').mockImplementation(() => undefined);
        const { service, repository } = setup({
          posts: [{ publishDate: hoursAgo(24) }, { publishDate: hoursAgo(24) }],
          analytics,
        });

        await service.capture();

        expect(analytics).toHaveBeenCalledTimes(2);
        expect(repository.save).not.toHaveBeenCalled();
      }
    );

    it('captures a post again that was published again', async () => {
      const first = { ...row('post-0', 5), createdAt: hoursAgo(200) };
      const { service, rows, checkPostAnalytics } = setup({
        posts: [{ publishDate: hoursAgo(24), publishedAt: hoursAgo(24) }],
        rows: [first],
      });

      await service.capture();

      expect(checkPostAnalytics).toHaveBeenCalledTimes(1);
      expect(rows).toHaveLength(1);
      expect(JSON.parse(rows[0].metrics)[0].value).toBe(120);
    });

    it('counts its looks from zero after a post was published again', async () => {
      const empty = jest.fn().mockResolvedValue([]);
      const posts = [{ publishDate: hoursAgo(24), publishedAt: hoursAgo(26) }];
      const { service } = setup({ posts, analytics: empty });
      for (let hour = 0; hour < 4; hour++) {
        await service.capture();
      }
      expect(empty).toHaveBeenCalledTimes(3);

      const again = setup({
        posts: [{ publishDate: hoursAgo(24), publishedAt: hoursAgo(24) }],
      });
      await again.service.capture();

      expect(again.rows).toHaveLength(1);
    });

    it('returns the cursor of the next page', async () => {
      const { service } = setup({
        posts: Array.from({ length: 50 }, () => ({
          publishDate: hoursAgo(1),
        })),
      });

      expect(await service.capture()).toBe('post-49');
      expect(await setup().service.capture()).toBeNull();
    });
  });

  it('returns the ages of one post of the organization', async () => {
    const { service } = setup({
      posts: [{ publishDate: hoursAgo(30) }],
      rows: [row('post-0', 40, 6), row('post-0', 90, 24)],
    });

    expect(await service.history('org-1', 'post-0')).toEqual([
      expect.objectContaining({
        hours: 6,
        metrics: [{ key: 'views', label: 'Views', value: 40 }],
      }),
      expect.objectContaining({ hours: 24 }),
    ]);
    expect(await service.history('org-2', 'post-0')).toEqual([]);
  });

  it('leaves out the numbers of an earlier publication', async () => {
    const { service } = setup({
      posts: [{ publishDate: hoursAgo(30), publishedAt: hoursAgo(30) }],
      rows: [
        row('post-0', 40, 6),
        { ...row('post-0', 900, 24), createdAt: hoursAgo(90) },
      ],
    });

    expect(
      (await service.history('org-1', 'post-0')).map(({ hours }) => hours)
    ).toEqual([6]);
    expect((await service.compare('org-1', 'channel-1', 24)).posts).toEqual([]);
  });

  describe('compare', () => {
    it('puts the posts of a channel side by side at the same age', async () => {
      const { service } = setup({
        posts: [
          { publishDate: hoursAgo(30) },
          { publishDate: hoursAgo(60) },
          { publishDate: hoursAgo(90) },
        ],
        rows: [
          row('post-0', 300),
          row('post-1', 100),
          row('post-2', 200),
          row('post-2', 9999, 72),
        ],
      });

      const result = await service.compare('org-1', 'channel-1', 24);

      expect(result.hours).toBe(24);
      expect(result.medians).toEqual([
        { key: 'views', label: 'Views', value: 200 },
      ]);
      expect(result.posts.map((p) => [p.id, p.metrics[0].value])).toEqual([
        ['post-0', 300],
        ['post-1', 100],
        ['post-2', 200],
      ]);
      expect(result.posts[0]).toMatchObject({ content: 'Episode 0' });
    });

    it('leaves out a post that was deleted since', async () => {
      const { service } = setup({
        posts: [{ publishDate: hoursAgo(30) }],
        rows: [row('post-0', 10), row('gone', 1000)],
      });

      const result = await service.compare('org-1', 'channel-1', 24);

      expect(result.posts).toHaveLength(1);
      expect(result.medians[0].value).toBe(10);
    });

    it('does not find a channel of another organization', async () => {
      const { service } = setup();
      await expect(
        service.compare('org-2', 'channel-1', 24)
      ).rejects.toMatchObject({ status: 404 });
    });
  });

  describe('bestTimes', () => {
    // 15:00 and 18:00 UTC are 18:00 and 21:00 in Istanbul
    const at = (day: number, hour: number) =>
      new Date(Date.UTC(2026, 11, day, hour));

    const channel = (list: [Date, number][]) =>
      setup({
        posts: list.map(([publishDate]) => ({ publishDate })),
        rows: list.map(([, views], index) => row(`post-${index}`, views)),
      });

    it('compares the hours and the days in the time zone asked for', async () => {
      const { service } = channel([
        [at(1, 15), 100],
        [at(2, 15), 120],
        [at(3, 15), 5000],
        [at(4, 15), 80],
        [at(5, 15), 110],
        [at(6, 18), 200],
        [at(7, 18), 220],
        [at(8, 18), 240],
        [at(9, 18), 260],
        [at(10, 21), 9000],
      ]);

      const result = await service.bestTimes(
        'org-1',
        'channel-1',
        'Europe/Istanbul'
      );

      expect(result).toMatchObject({ posts: 10, missing: 0, median: 210 });
      // midnight has one post only, one episode that took off says nothing
      expect(result.hours).toEqual([
        { value: 21, posts: 4, median: 230 },
        { value: 18, posts: 5, median: 110 },
      ]);
    });

    it('finds the views a channel sends only by their name', async () => {
      const { service, rows } = channel([[at(1, 15), 100]]);
      rows[0].metrics = JSON.stringify([
        { label: 'Likes', value: 3 },
        { label: 'Views', value: 100 },
      ]);

      expect(
        await service.bestTimes('org-1', 'channel-1', 'UTC')
      ).toMatchObject({ posts: 1, median: 100 });
    });

    it('says how many posts are missing before it compares', async () => {
      const { service } = channel([
        [at(1, 15), 100],
        [at(2, 15), 120],
        [at(3, 15), 140],
      ]);

      expect(await service.bestTimes('org-1', 'channel-1', 'UTC')).toEqual({
        posts: 3,
        missing: 7,
        median: 120,
        hours: [],
        weekdays: [],
      });
    });

    it('reads plays where a platform counts those instead of views', async () => {
      const { service } = setup({
        posts: [{ publishDate: at(1, 15) }],
        rows: [
          {
            ...row('post-0', 0),
            metrics: JSON.stringify([
              { key: 'plays', label: 'Plays', value: 70 },
            ]),
          },
        ],
      });

      expect(
        await service.bestTimes('org-1', 'channel-1', 'UTC')
      ).toMatchObject({ posts: 1, median: 70 });
    });
  });
});
