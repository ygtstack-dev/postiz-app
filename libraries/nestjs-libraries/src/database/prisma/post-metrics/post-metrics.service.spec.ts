import { HttpException } from '@nestjs/common';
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
jest.mock('@gitroom/nestjs-libraries/integrations/integration.manager', () => ({
  IntegrationManager: class {},
}));
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/notifications/notification.service',
  () => ({ NotificationService: class {} })
);
jest.mock('@gitroom/nestjs-libraries/chat/ai.texts.service', () => ({
  AiTextsService: class {},
}));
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
    completedAt?: Date | null;
  };

  const setup = (
    options: {
      posts?: Record<string, any>[];
      rows?: Row[];
      channel?: Record<string, any> | null;
      analytics?: jest.Mock;
      late?: jest.Mock;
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
      batchId: null as string | null,
      settings: '{}',
      integration: { id: 'channel-1', providerIdentifier: 'plain' },
      ...post,
    }));
    const rows: any[] = (options.rows || []).map((row, index) => ({
      id: `row-${index}`,
      organizationId: 'org-1',
      completedAt: now,
      ...row,
    }));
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
      getIncomplete: jest.fn(async () =>
        rows.filter((row) => row.completedAt === null)
      ),
      getPublications: jest.fn(async (ids: string[]) =>
        posts.filter((post: any) => ids.includes(post.id))
      ),
      complete: jest.fn(
        async (id: string, metrics: string, completedAt: Date | null) => {
          Object.assign(
            rows.find((row) => row.id === id),
            { metrics, completedAt }
          );
        }
      ),
      getLatestRows: jest.fn(async (org: string, hours: number) =>
        rows.filter((row) => org === 'org-1' && row.hours === hours)
      ),
      getEpisodePosts: jest.fn(async (_org: string, ids: string[]) =>
        posts
          .filter((post: any) => ids.includes(post.id))
          .map(({ settings, ...post }: any) => post)
      ),
      getPostSettings: jest.fn(async (_org: string, ids: string[]) =>
        posts
          .filter((post: any) => ids.includes(post.id))
          .map(({ id, settings }: any) => ({ id, settings }))
      ),
      getOrganizations: jest.fn(async () => ['org-1']),
    };
    const delayedPostAnalytics = options.late || jest.fn();
    const inAppNotification = jest.fn().mockResolvedValue(undefined);
    const weekComment = jest
      .fn()
      .mockRejectedValue(
        new HttpException({ code: 'ai_not_configured', message: '' }, 400)
      );
    const checkPostAnalytics =
      options.analytics ||
      jest
        .fn()
        .mockResolvedValue([
          { key: 'views', label: 'Views', total: '120', data: [] },
        ]);
    const service = new PostMetricsService(
      repository as any,
      { checkPostAnalytics, delayedPostAnalytics } as any,
      {
        getIntegrationById: jest.fn(async (org: string) =>
          org === 'org-1' && options.channel !== null
            ? { id: 'channel-1', ...options.channel }
            : null
        ),
      } as any,
      {
        getSocialIntegration: (identifier: string) =>
          identifier === 'late'
            ? { delayedAnalyticsHours: 96, delayedPostAnalytics: jest.fn() }
            : {},
      } as any,
      { inAppNotification } as any,
      { weekComment } as any
    );
    return {
      service,
      repository,
      rows,
      checkPostAnalytics,
      delayedPostAnalytics,
      inAppNotification,
      weekComment,
    };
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
        completedAt: now,
      });
    });

    it.each([
      [6, 'late', now],
      [24, 'late', null],
      [24, 'plain', now],
    ])(
      'leaves out what the platform is late with at %s hours (%s)',
      async (hours, providerIdentifier, completedAt) => {
        const { service, rows } = setup({
          posts: [
            {
              publishDate: hoursAgo(hours),
              integration: { id: 'channel-1', providerIdentifier },
            },
          ],
          analytics: jest.fn().mockResolvedValue([
            { key: 'views', label: 'Views', total: '120' },
            { key: 'watch', label: 'Watch', total: '3', delayed: true },
          ]),
        });

        await service.capture();

        expect(JSON.parse(rows[0].metrics)).toEqual([
          { key: 'views', label: 'Views', value: 120 },
        ]);
        expect(rows[0].completedAt).toEqual(completedAt);
      }
    );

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

    it('draws the newest posts against the median retention', async () => {
      const { service, rows } = setup({
        posts: [
          { publishDate: hoursAgo(30) },
          { publishDate: hoursAgo(60) },
          { publishDate: hoursAgo(90) },
        ],
        rows: [row('post-0', 1), row('post-1', 2), row('post-2', 3)],
      });
      [0.9, 0.5, 0.7].forEach((value, index) => {
        rows[index].metrics = JSON.stringify([
          { key: 'views', label: 'Views', value: 1 },
          {
            key: 'audience_retention',
            label: 'Retention',
            value,
            ratio: true,
            seconds: 60,
            curve: [{ position: 0.5, value }],
          },
        ]);
      });
      rows[0].completedAt = null;

      const result = await service.compare('org-1', 'channel-1', 24);

      expect(result.retention.median).toEqual([{ position: 0.5, value: 0.7 }]);
      expect(result.retention.posts[0]).toEqual({
        id: 'post-0',
        content: 'Episode 0',
        publishDate: hoursAgo(30),
        seconds: 60,
        curve: [{ position: 0.5, value: 0.9 }],
      });
      // the table has the single numbers only
      expect(result.medians.map((metric) => metric.key)).toEqual(['views']);
      expect(result.posts[0].metrics.map((metric) => metric.key)).toEqual([
        'views',
      ]);
      expect(result.posts.map((post) => post.waiting)).toEqual([
        true,
        false,
        false,
      ]);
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

  describe('complete', () => {
    const integration = { id: 'channel-1', providerIdentifier: 'late' };
    const waiting = (hours = 24): Row => ({
      ...row('post-0', 120, hours),
      createdAt: hoursAgo(1),
      completedAt: null,
    });
    const late = (missing = false) =>
      jest.fn().mockResolvedValue({
        metrics: [
          { key: 'watch', label: 'Watch', total: '300', data: [] },
          {
            key: 'audience_retention',
            label: 'Retention',
            ratio: true,
            curveSeconds: 60,
            data: [],
            curve: [
              { position: 0.5, value: 0.60004 },
              { position: 1, value: 0.2 },
            ],
          },
        ],
        missing,
      });
    const at = (age: number, options: Parameters<typeof setup>[0] = {}) =>
      setup({
        posts: [{ publishDate: hoursAgo(age), integration }],
        rows: [waiting()],
        late: late(),
        ...options,
      });

    it('waits until the platform has the numbers of the age', async () => {
      const { service, rows, delayedPostAnalytics } = at(24 + 95);
      rows[0].createdAt = hoursAgo(95);

      await service.complete();

      expect(delayedPostAnalytics).not.toHaveBeenCalled();
      expect(rows[0].completedAt).toBeNull();
    });

    it('adds them to the ones that were kept', async () => {
      const { service, rows, delayedPostAnalytics } = at(24 + 96);
      rows[0].createdAt = hoursAgo(96);

      expect(await service.complete()).toBeNull();

      expect(delayedPostAnalytics).toHaveBeenCalledWith('org-1', 'post-0', 24);
      expect(rows[0].completedAt).toEqual(now);
      expect(JSON.parse(rows[0].metrics)).toEqual([
        { key: 'views', label: 'Views', value: 120 },
        { key: 'watch', label: 'Watch', value: 300 },
        {
          key: 'audience_retention',
          label: 'Retention',
          value: 0.4,
          ratio: true,
          seconds: 60,
          curve: [
            { position: 0.5, value: 0.6 },
            { position: 1, value: 0.2 },
          ],
        },
      ]);
    });

    it('keeps what is there and asks again a day later for the rest', async () => {
      const { service, rows, delayedPostAnalytics } = at(24 + 96, {
        late: late(true),
      });
      rows[0].createdAt = hoursAgo(96);

      await service.complete();
      await service.complete();

      expect(delayedPostAnalytics).toHaveBeenCalledTimes(1);
      expect(rows[0].completedAt).toBeNull();
      expect(JSON.parse(rows[0].metrics)).toHaveLength(3);

      jest.setSystemTime(new Date(now.getTime() + 24 * 60 * 60 * 1000));
      delayedPostAnalytics.mockResolvedValue({
        metrics: [{ key: 'watch', label: 'Watch', total: '310', data: [] }],
        missing: false,
      });
      await service.complete();

      expect(rows[0].completedAt).not.toBeNull();
      // a number that came again replaces itself
      expect(
        JSON.parse(rows[0].metrics).map((p: any) => [p.key, p.value])
      ).toEqual([
        ['views', 120],
        ['audience_retention', 0.4],
        ['watch', 310],
      ]);
    });

    it.each([
      ['a rest that never comes', late(true)],
      [
        'a channel that cannot be asked',
        jest.fn().mockResolvedValue(undefined),
      ],
      ['a platform that fails', jest.fn().mockRejectedValue(new Error('down'))],
    ])('stops waiting for %s after ten days', async (_case, answer) => {
      jest.spyOn(console, 'error').mockImplementation(() => undefined);
      const before = at(24 + 96 + 239, { late: answer });
      before.rows[0].createdAt = hoursAgo(335);
      await before.service.complete();
      expect(before.rows[0].completedAt).toBeNull();
      (ioRedis as any).data.clear();

      const after = at(24 + 96 + 241, { late: answer });
      after.rows[0].createdAt = hoursAgo(337);
      await after.service.complete();
      expect(after.rows[0].completedAt).toEqual(now);
    });

    it.each([['disabled'], ['refreshNeeded'], ['inBetweenSteps']])(
      'leaves a channel alone that is %s',
      async (flag) => {
        const posts = [
          {
            publishDate: hoursAgo(24 + 96),
            integration: { ...integration, [flag]: true },
          },
        ];
        const { service, rows, delayedPostAnalytics } = at(24 + 96, { posts });
        rows[0].createdAt = hoursAgo(96);

        await service.complete();

        expect(delayedPostAnalytics).not.toHaveBeenCalled();
        expect(rows[0].completedAt).toBeNull();
      }
    );

    it('goes on with the next age after an answer it cannot read', async () => {
      jest.spyOn(console, 'error').mockImplementation(() => undefined);
      const { service, rows } = at(24 + 96, {
        rows: [waiting(), waiting()],
        late: late().mockResolvedValueOnce({
          metrics: [{ key: 'curve', curve: [{ position: 1 }] }],
          missing: false,
        }),
      });
      rows.forEach((item) => {
        item.createdAt = hoursAgo(96);
      });

      await service.complete();

      expect(rows.map((item) => item.completedAt)).toEqual([null, now]);
    });

    it('does not wait for a post that is gone or was published again', async () => {
      const gone = at(24 + 96, { posts: [] });
      await gone.service.complete();
      expect(gone.rows[0].completedAt).toEqual(now);

      const again = at(24 + 96);
      again.rows[0].createdAt = hoursAgo(500);
      await again.service.complete();
      expect(again.rows[0].completedAt).toEqual(now);
      expect(again.delayedPostAnalytics).not.toHaveBeenCalled();
    });
  });

  describe('scorecard', () => {
    const youtube = { id: 'yt', name: 'Show', providerIdentifier: 'late' };
    const facebook = { id: 'fb', name: 'Page', providerIdentifier: 'plain' };
    const episode = (
      number: number,
      integration: { id: string },
      change: Record<string, any> = {}
    ) => ({
      publishDate: hoursAgo(30 + number),
      batchId: `episode-${number}`,
      integration,
      settings:
        integration.id === 'yt'
          ? JSON.stringify({ title: `Episode ${number}`, secret: 'x' })
          : '{}',
      ...change,
    });
    const views = (...values: number[]) =>
      values.map((value, index) => row(`post-${index}`, value));

    it('has a row per episode with the channels it went out on', async () => {
      const { service, rows } = setup({
        posts: [
          episode(3, facebook),
          episode(3, youtube),
          episode(2, youtube),
          episode(1, youtube),
        ],
        rows: views(50, 300, 200, 100),
      });
      rows[1].metrics = JSON.stringify([
        { key: 'views', label: 'Views', value: 300 },
        { key: 'likes', label: 'Likes', value: 20 },
        { key: 'comments', label: 'Comments', value: 4 },
        { key: 'audience_retention', label: 'R', value: 0.4, curve: [] },
      ]);
      rows[0].metrics = JSON.stringify([
        { label: 'Views', value: 50 },
        { key: 'reactions', label: 'Reactions', value: 5 },
      ]);

      const { hours, episodes } = await service.scorecard('org-1', 24);

      expect(hours).toBe(24);
      expect(episodes.map(({ id }) => id)).toEqual([
        'episode-3',
        'episode-2',
        'episode-1',
      ]);
      expect(episodes[0]).toMatchObject({
        title: 'Episode 3',
        // the median of the channel with enough posts is 200
        score: 1.5,
        totals: { views: 350, likes: 25, comments: 4, shares: null },
      });
      expect(episodes[0].channels).toEqual([
        expect.objectContaining({
          postId: 'post-0',
          integration: facebook,
          views: 50,
          score: null,
        }),
        expect.objectContaining({
          postId: 'post-1',
          integration: youtube,
          views: 300,
          score: 1.5,
        }),
      ]);
      expect(
        episodes[0].channels[1].metrics.map((metric) => metric.key)
      ).toEqual(['views', 'likes', 'comments']);
      expect(JSON.stringify(episodes)).not.toContain('secret');
    });

    it('takes posts made one by one for episodes of their own', async () => {
      const { service } = setup({
        posts: [
          episode(2, facebook, { batchId: null }),
          episode(1, facebook, { batchId: null }),
        ],
        rows: views(50, 40),
      });

      const { episodes } = await service.scorecard('org-1', 24);

      expect(episodes.map(({ title }) => title)).toEqual([
        'Episode 0',
        'Episode 1',
      ]);
    });

    it('reads the settings of the episodes it shows only', async () => {
      const posts = Array.from({ length: 40 }, (_, i) =>
        episode(40 - i, youtube)
      );
      const { service, repository } = setup({
        posts,
        rows: views(...posts.map(() => 100)),
      });

      const { episodes } = await service.scorecard('org-1', 24);

      expect(episodes).toHaveLength(30);
      expect(episodes[0].title).toBe('Episode 40');
      expect(repository.getPostSettings.mock.calls[0][1]).toHaveLength(30);
    });

    it('gives nothing of another organization', async () => {
      const { service } = setup({
        posts: [episode(1, youtube)],
        rows: views(50),
      });
      expect((await service.scorecard('org-2', 24)).episodes).toEqual([]);
    });

    describe('of a week', () => {
      const monday = new Date('2026-12-21T06:30:00.000Z');
      const daysBefore = (days: number) =>
        new Date(monday.getTime() - days * 24 * 60 * 60 * 1000);
      const week = () => {
        const all = setup({
          posts: [
            episode(4, youtube, { releaseURL: 'https://youtu.be/4' }),
            episode(3, youtube, {
              releaseURL: 'https://youtu.be/3',
              settings: '{"title":"<b>Third</b>"}',
            }),
            episode(2, youtube),
            episode(1, youtube),
          ].map((post, index) => ({
            ...post,
            publishDate: daysBefore(index * 4 + 2),
          })),
          rows: views(400, 100, 200, 200),
        });
        all.rows.forEach((item, index) => {
          item.createdAt = daysBefore(index * 4 + 1);
        });
        return all;
      };

      it('is told on Monday morning, once', async () => {
        jest.setSystemTime(monday);
        const { service, inAppNotification } = week();

        expect(await service.weeklySummaries()).toBeNull();
        await service.weeklySummaries();

        expect(inAppNotification).toHaveBeenCalledTimes(1);
        const [org, subject, message, email, digest, type] =
          inAppNotification.mock.calls[0];
        expect([org, email, digest, type]).toEqual([
          'org-1',
          true,
          false,
          'info',
        ]);
        expect(subject).toBe('Your week: 2 posts with 500 views');
        expect(message).toContain('"Episode 4"');
        expect(message).toContain('400 views, 2x your usual');
        expect(message).toContain('https://youtu.be/4');
        // the same text is sent as the html of an e-mail
        expect(message).not.toMatch(/[<>]/);
      });

      it('says in words what stood out', async () => {
        jest.setSystemTime(monday);
        const { service, rows, weekComment, inAppNotification } = week();
        const curve = (values: number[]) =>
          JSON.stringify([
            { key: 'views', label: 'Views', value: 100 },
            { key: 'likes', label: 'Likes', value: 7 },
            {
              key: 'audience_retention',
              label: 'Retention',
              value: 0.5,
              seconds: 600,
              curve: values.map((value, index) => ({
                position: (index + 1) / values.length,
                value,
              })),
            },
          ]);
        rows[0].metrics = curve([0.91, 0.4]);
        rows[1].metrics = curve([0.7, 0.6]);
        rows[2].metrics = curve([0.5, 0.5]);
        weekComment.mockResolvedValue('Episode 4 held its viewers.');

        await service.weeklySummaries();

        expect(weekComment).toHaveBeenCalledTimes(1);
        const [org, posts] = weekComment.mock.calls[0];
        expect(org).toBe('org-1');
        expect(posts[0]).toEqual({
          title: 'Episode 4',
          timesUsual: 1,
          views: 100,
          likes: 7,
          comments: null,
          shares: null,
          watching: [
            { second: 300, percent: 91, usual: 70 },
            { second: 600, percent: 40, usual: 50 },
          ],
        });
        const message = inAppNotification.mock.calls[0][2];
        expect(message).toContain(' · Episode 4 held its viewers. · All of');

        // two videos do not say what is usual
        (ioRedis as any).data.clear();
        rows[2].metrics = JSON.stringify([
          { key: 'views', label: 'Views', value: 100 },
        ]);
        await service.weeklySummaries();
        expect(weekComment.mock.calls[1][1][0].watching).toEqual([
          { second: 300, percent: 91 },
          { second: 600, percent: 40 },
        ]);
      });

      it('is told without words when nobody can write them', async () => {
        jest.setSystemTime(monday);
        const warn = jest.spyOn(console, 'warn').mockImplementation();
        const { service, weekComment, inAppNotification } = week();

        await service.weeklySummaries();
        // no key is not a failure
        expect(warn).not.toHaveBeenCalled();
        expect(inAppNotification.mock.calls[0][2]).toContain('"Episode 4"');

        (ioRedis as any).data.clear();
        weekComment.mockRejectedValue(
          new HttpException({ code: 'ai_budget_reached', message: '' }, 400)
        );
        await service.weeklySummaries();
        expect(warn.mock.calls[0].join(' ')).toContain('ai_budget_reached');
        expect(inAppNotification).toHaveBeenCalledTimes(2);
      });

      it.each([
        ['before six', '2026-12-21T05:59:00.000Z'],
        ['on another day', '2026-12-22T08:00:00.000Z'],
      ])('is not told %s', async (_case, date) => {
        jest.setSystemTime(new Date(date));
        const { service, inAppNotification } = week();
        await service.weeklySummaries();
        expect(inAppNotification).not.toHaveBeenCalled();
      });

      it('is tried again when it could not be written', async () => {
        jest.setSystemTime(monday);
        jest.spyOn(console, 'error').mockImplementation(() => undefined);
        const { service, repository, inAppNotification } = week();
        repository.getLatestRows.mockRejectedValueOnce(new Error('database'));

        await service.weeklySummaries();
        expect(inAppNotification).not.toHaveBeenCalled();
        await service.weeklySummaries();

        expect(inAppNotification).toHaveBeenCalledTimes(1);
      });

      it('is written by the next run after a restart in the middle', async () => {
        jest.setSystemTime(monday);
        const { service, weekComment, inAppNotification } = week();
        // the process ends while the comment is written
        weekComment.mockReturnValueOnce(new Promise(() => undefined));
        service.weeklySummaries();
        await jest.advanceTimersByTimeAsync(60 * 60 * 1000);

        await service.weeklySummaries();
        expect(inAppNotification).toHaveBeenCalledTimes(1);
      });

      it('is not sent a second time when an e-mail of it failed', async () => {
        jest.setSystemTime(monday);
        jest.spyOn(console, 'error').mockImplementation(() => undefined);
        const { service, inAppNotification } = week();
        inAppNotification.mockRejectedValueOnce(new Error('no mail'));

        await service.weeklySummaries();
        await service.weeklySummaries();

        expect(inAppNotification).toHaveBeenCalledTimes(1);
      });

      it('goes from Monday six to Monday six, whenever it is written', async () => {
        jest.setSystemTime(new Date('2026-12-21T10:05:00.000Z'));
        const { service, rows, repository, inAppNotification } = week();
        // the first hour of this week, the last and the first one told now,
        // and the last one told a week ago
        [
          '2026-12-21T06:00:00.000Z',
          '2026-12-21T05:59:00.000Z',
          '2026-12-14T06:00:00.000Z',
          '2026-12-14T05:59:00.000Z',
        ].forEach((date, index) => {
          rows[index].createdAt = new Date(date);
        });

        await service.weeklySummaries();

        expect(repository.getOrganizations).toHaveBeenCalledWith(
          24,
          new Date('2026-12-14T06:00:00.000Z'),
          new Date('2026-12-21T06:00:00.000Z'),
          expect.any(Number),
          undefined
        );
        expect(inAppNotification.mock.calls[0][1]).toBe(
          'Your week: 2 posts with 300 views'
        );
      });

      it('counts every post of a busy week', async () => {
        jest.setSystemTime(monday);
        const posts = Array.from({ length: 40 }, (_, i) => ({
          ...episode(40 - i, youtube),
          publishDate: daysBefore(3),
        }));
        const { service, rows, inAppNotification } = setup({
          posts,
          rows: views(...posts.map((_, i) => (i === 39 ? 9000 : 100))),
        });
        rows.forEach((item) => {
          item.createdAt = daysBefore(2);
        });

        await service.weeklySummaries();

        const [, subject, message] = inAppNotification.mock.calls[0];
        expect(subject).toBe('Your week: 40 posts with 12,900 views');
        expect(message).toContain('"Episode 1": 9,000 views');
      });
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
