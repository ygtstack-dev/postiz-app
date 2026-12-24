import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import { ChatReportsService } from '@gitroom/nestjs-libraries/database/prisma/notifications/chat-reports.service';
import { ChatNotificationsService } from '@gitroom/nestjs-libraries/database/prisma/notifications/chat-notifications.service';

jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service',
  () => ({ IntegrationService: class {} })
);
jest.mock('@gitroom/nestjs-libraries/integrations/integration.manager', () => ({
  IntegrationManager: class {},
}));
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/posts/posts.service',
  () => ({
    PostsService: class {},
  })
);
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/post-metrics/post-metrics.service',
  () => ({ PostMetricsService: class {} })
);
jest.mock('isomorphic-dompurify', () => ({
  __esModule: true,
  default: { addHook: jest.fn(), sanitize: (value: string) => value },
}));

// the times are of Istanbul, three hours before UTC
const at = (time: string) => new Date(`${time.replace(' ', 'T')}:00.000+03:00`);

describe('ChatReportsService', () => {
  const off = {
    report: false,
    time: '22:30',
    takeoff: false,
    factor: 2,
    slowStart: false,
    emptyDays: false,
    problems: false,
  };

  const integrations: Record<string, any> = {
    video: { id: 'video', name: 'Merak Mo', providerIdentifier: 'video' },
    photo: { id: 'photo', name: 'Merak Mo', providerIdentifier: 'photo' },
    chat: { id: 'chat', name: 'Haberler', providerIdentifier: 'chat' },
    gone: {
      id: 'gone',
      name: 'Eski',
      providerIdentifier: 'photo',
      disabled: true,
    },
  };

  const post = (id: string, publishDate: string, overrides: any = {}) => {
    const { channel = 'video', publishedAt, updatedAt, ...rest } = overrides;
    const planned = at(publishDate);
    return {
      id,
      state: 'PUBLISHED',
      publishDate: planned,
      publishedAt: publishedAt ? at(publishedAt) : null,
      updatedAt: updatedAt ? at(updatedAt) : planned,
      intervalInDays: null as number | null,
      integration: {
        customName: null as string | null,
        disabled: false,
        ...integrations[channel],
      },
      ...rest,
    };
  };

  const setup = (
    settings: Partial<typeof off>,
    options: {
      posts?: ReturnType<typeof post>[];
      failed?: any[];
      usual?: any[];
      viewsNow?: jest.Mock;
      send?: jest.Mock;
      organizations?: string[];
      since?: string | null;
    } = {}
  ) => {
    const posts = options.posts || [];
    const sendNotification =
      options.send || jest.fn().mockResolvedValue(undefined);
    const postsService = {
      getPostsOfDays: jest.fn(async (_org: string, from: Date, to: Date) =>
        posts.filter(
          (p) =>
            p.publishDate < to &&
            (p.intervalInDays || +p.publishDate >= +from - 48 * 60 * 60 * 1000)
        )
      ),
      getFailedPosts: jest.fn(
        async (_org: string, { id }: { id?: { in: string[] } }) =>
          (options.failed || [])
            .map((p) => ({
              failedAt: at('2026-12-24 21:00'),
              reason: null as string | null,
              online: false,
              ...p,
            }))
            .filter((p) => !id || id.in.includes(p.id))
      ),
    };
    const postMetrics = {
      viewsNow: options.viewsNow || jest.fn().mockResolvedValue(null),
      newAgainstUsual: jest.fn().mockResolvedValue(options.usual || []),
    };
    const names: Record<string, any> = {
      chat: { name: 'Chat' },
      video: { name: 'YouTube' },
      photo: { name: 'Instagram' },
    };
    const chat = new ChatNotificationsService(
      {
        getPostTexts: async (_org: string, ids: string[]) =>
          ids.map((id) => ({
            id: id,
            batchId: null as string | null,
            content: '',
            settings: JSON.stringify({ title: `Bölüm ${id}` }),
            integration:
              posts.find((p) => p.id === id)?.integration || integrations.video,
          })),
      } as any,
      { sendNotification, inTime: (work: Promise<unknown>) => work } as any,
      {
        getSocialIntegration: (identifier: string) => names[identifier],
      } as any
    );
    const activeChannels = jest.spyOn(chat, 'activeChannels').mockResolvedValue(
      (options.organizations || ['org-1']).map((organizationId) => ({
        id: 'chat',
        organizationId,
        maxLength: 4096,
        settings: { ...off, ...settings },
      }))
    );
    if (options.since !== null) {
      for (const organization of options.organizations || ['org-1']) {
        chat.problemsSince(
          organization,
          at(options.since || '2026-12-01 00:00')
        );
      }
    }
    const service = new ChatReportsService(
      chat,
      postsService as any,
      postMetrics as any
    );
    const messages = () => sendNotification.mock.calls.map((p) => p[2]);
    const run = (time: string) => {
      jest.setSystemTime(at(time));
      return service.run();
    };
    return {
      service,
      postsService,
      postMetrics,
      sendNotification,
      activeChannels,
      messages,
      run,
    };
  };

  let error: jest.SpyInstance;

  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    error = jest.spyOn(console, 'error').mockImplementation();
  });

  afterEach(() => {
    (ioRedis as any).data.clear();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('is one query without an active channel', async () => {
    const { run, activeChannels, postsService, postMetrics } = setup(
      {},
      { organizations: [] }
    );
    await run('2026-12-24 22:30');
    expect(activeChannels).toHaveBeenCalledTimes(1);
    expect(postsService.getPostsOfDays).not.toHaveBeenCalled();
    expect(postsService.getFailedPosts).not.toHaveBeenCalled();
    expect(postMetrics.newAgainstUsual).not.toHaveBeenCalled();
  });

  it('asks for nothing that is switched off', async () => {
    const { run, sendNotification, postsService, postMetrics } = setup({});
    await run('2026-12-24 22:30');
    expect(postsService.getPostsOfDays).not.toHaveBeenCalled();
    expect(postsService.getFailedPosts).not.toHaveBeenCalled();
    expect(postMetrics.newAgainstUsual).not.toHaveBeenCalled();
    expect(sendNotification).not.toHaveBeenCalled();
  });

  describe('evening report', () => {
    it('tells what was published, what failed and what waits', async () => {
      const { run, messages } = setup(
        { report: true },
        {
          posts: [
            post('1', '2026-12-24 23:15', { state: 'QUEUE' }),
            post('2', '2026-12-24 21:00', {
              state: 'ERROR',
              channel: 'photo',
            }),
            post('3', '2026-12-24 18:00', { publishedAt: '2026-12-24 18:01' }),
            post('4', '2026-12-24 12:00', { channel: 'photo' }),
            post('5', '2026-12-24 13:00', { state: 'DRAFT' }),
            post('6', '2026-12-24 14:00', { channel: 'chat' }),
            post('7', '2026-12-24 20:00', { state: 'QUEUE' }),
          ],
          failed: [{ id: '2', code: 'disabled' }],
          viewsNow: jest.fn(async (_org, id) => (id === '3' ? 1240 : null)),
        }
      );

      await run('2026-12-24 22:30');

      expect(messages()).toEqual([
        [
          'Günün raporu · 24 Aralık Perşembe',
          '✅ Merak Mo (Instagram): Bölüm 4',
          '✅ Merak Mo (YouTube): Bölüm 3 · 1.240 izlenme',
          '❌ Merak Mo (Instagram): Bölüm 2 çıkmadı: kanal devre dışı',
          '⏳ Merak Mo (YouTube): Bölüm 7 · saat 20.00, gecikti',
          '⏳ Merak Mo (YouTube): Bölüm 1 · saat 23.15',
        ].join('\n'),
      ]);
    });

    it('says what an error of a post means', async () => {
      const failed = (id: string) =>
        post(id, '2026-12-24 21:00', { state: 'ERROR' });
      const { run, messages } = setup(
        { report: true },
        {
          posts: ['1', '2', '3', '4', '5', '6'].map(failed),
          failed: [
            { id: '1', online: true, reason: 'The thumbnail was refused' },
            { id: '2', code: 'unconfirmed', reason: 'long English text' },
            { id: '3', reason: `Too long\n${'x'.repeat(300)}` },
            { id: '4' },
            { id: '6', code: 'unconfirmed', online: true },
          ],
          viewsNow: jest.fn().mockResolvedValue(7),
        }
      );

      await run('2026-12-24 22:30');

      const lines = messages()[0].split('\n').slice(1);
      expect(lines).toEqual([
        '⚠️ Merak Mo (YouTube): Bölüm 1 · 7 izlenme · yayında ama bir şey eksik: The thumbnail was refused',
        '❓ Merak Mo (YouTube): Bölüm 2 · yayımlanıp yayımlanmadığı bilinmiyor, yeniden paylaşmadan önce kanala bakın',
        expect.stringMatching(
          /^❌ Merak Mo \(YouTube\): Bölüm 3 çıkmadı: Too long x+…$/
        ),
        '❌ Merak Mo (YouTube): Bölüm 4 çıkmadı',
        // the workflow tries it again
        '⏳ Merak Mo (YouTube): Bölüm 5 · yeniden deneniyor',
        '⚠️ Merak Mo (YouTube): Bölüm 6 · 7 izlenme · yayında ama devamının çıkıp çıkmadığı bilinmiyor, yeniden paylaşmadan önce kanala bakın',
      ]);
      expect(lines[2].length).toBeLessThan(180);
    });

    it('takes a post for published while its comment is tried again', async () => {
      const { run, messages } = setup(
        { report: true },
        {
          posts: [
            post('1', '2026-12-24 21:00', {
              state: 'ERROR',
              publishedAt: '2026-12-24 21:01',
            }),
          ],
          viewsNow: jest.fn().mockResolvedValue(7),
        }
      );

      await run('2026-12-24 22:30');

      expect(messages()[0].split('\n')[1]).toBe(
        '✅ Merak Mo (YouTube): Bölüm 1 · 7 izlenme'
      );
    });

    it.each([
      ['before the time', '2026-12-24 22:29', 0],
      ['at the time', '2026-12-24 22:30', 1],
      ['after a restart at 23:50', '2026-12-24 23:50', 1],
      ['three hours late, on the next day', '2026-12-25 01:30', 1],
      ['later than that', '2026-12-25 01:31', 0],
      ['in the morning', '2026-12-25 09:00', 0],
    ])('is sent for the 24th %s: %s', async (_name, time, count) => {
      const { run, messages } = setup(
        { report: true },
        {
          posts: [
            post('1', '2026-12-24 00:00'),
            post('2', '2026-12-24 23:59'),
            post('3', '2026-12-23 23:59'),
            post('4', '2026-12-25 00:00'),
          ],
        }
      );
      await run(time);
      expect(messages()).toHaveLength(count);
      if (count) {
        expect(messages()[0]).toContain('24 Aralık Perşembe');
        expect(messages()[0]).toContain('Bölüm 1');
        expect(messages()[0]).toContain('Bölüm 2');
        expect(messages()[0]).not.toContain('Bölüm 3');
        expect(messages()[0]).not.toContain('Bölüm 4');
      }
    });

    it('is sent once for a day, and again the day after', async () => {
      const { run, messages } = setup(
        { report: true },
        {
          posts: [post('1', '2026-12-24 12:00'), post('2', '2026-12-25 12:00')],
        }
      );
      await run('2026-12-24 22:30');
      await run('2026-12-24 22:35');
      await run('2026-12-25 00:05');
      expect(messages()).toHaveLength(1);

      await run('2026-12-25 22:30');
      expect(messages()).toHaveLength(2);
      expect(messages()[1]).toContain('25 Aralık Cuma');
      expect(messages()[1]).toContain('Bölüm 2');
      expect(messages()[1]).not.toContain('Bölüm 1');
    });

    describe('what went out after the report', () => {
      const evening = () => [
        post('1', '2026-12-24 12:00'),
        post('2', '2026-12-24 23:15', { state: 'QUEUE' }),
        post('3', '2026-12-24 23:30', { state: 'QUEUE' }),
        post('4', '2026-12-25 12:00'),
      ];
      const publish = (posts: ReturnType<typeof evening>) => {
        Object.assign(posts[1], {
          state: 'PUBLISHED',
          publishedAt: at('2026-12-24 23:16'),
        });
        Object.assign(posts[2], { state: 'ERROR' });
      };

      it('stands in the next one', async () => {
        const posts = evening();
        const { run, messages } = setup(
          { report: true },
          { posts, viewsNow: jest.fn().mockResolvedValue(5) }
        );
        await run('2026-12-24 22:30');
        expect(messages()[0]).toContain('Bölüm 2 · saat 23.15');
        publish(posts);
        await run('2026-12-25 22:30');

        expect(messages()[1]).toBe(
          [
            'Günün raporu · 25 Aralık Cuma',
            '✅ Merak Mo (YouTube): Bölüm 4 · 5 izlenme',
            '',
            'Dün rapordan sonra çıkanlar',
            '✅ Merak Mo (YouTube): Bölüm 2 · 5 izlenme',
          ].join('\n')
        );
      });

      it('is told on a day without posts too', async () => {
        const posts = evening().slice(0, 3);
        const { run, messages } = setup({ report: true }, { posts });
        await run('2026-12-24 22:30');
        publish(posts);
        await run('2026-12-25 22:30');
        expect(messages()[1]).toBe(
          'Dün rapordan sonra çıkanlar\n✅ Merak Mo (YouTube): Bölüm 2'
        );
      });

      it('goes by the time the report was sent, not by the planned one', async () => {
        const posts = evening();
        const { run, messages } = setup({ report: true }, { posts });
        publish(posts);
        // after a restart
        await run('2026-12-24 23:20');
        expect(messages()[0]).toContain('✅ Merak Mo (YouTube): Bölüm 2');
        await run('2026-12-25 22:30');
        expect(messages()[1]).not.toContain('Dün');
      });

      it('is not told when there was no report the day before', async () => {
        const posts = evening();
        const { run, messages } = setup({ report: true }, { posts });
        publish(posts);
        await run('2026-12-25 22:30');
        expect(messages()[0]).not.toContain('Dün');
      });
    });

    // nobody wants the report of a day that has just begun
    it('tells the day before at 00:15', async () => {
      const { run, messages } = setup(
        { report: true, time: '00:15' },
        {
          posts: [post('1', '2026-12-24 23:00'), post('2', '2026-12-25 00:10')],
        }
      );
      await run('2026-12-25 00:14');
      expect(messages()).toHaveLength(0);
      await run('2026-12-25 00:15');
      await run('2026-12-25 03:10');
      expect(messages()).toEqual([
        'Günün raporu · 24 Aralık Perşembe\n✅ Merak Mo (YouTube): Bölüm 1',
      ]);
    });

    it('sends nothing for a day without posts and looks once', async () => {
      const { run, sendNotification, postsService } = setup({ report: true });
      await run('2026-12-24 22:30');
      await run('2026-12-24 22:35');
      expect(sendNotification).not.toHaveBeenCalled();
      expect(postsService.getPostsOfDays).toHaveBeenCalledTimes(1);
    });

    it('counts a repeating post with its occurrence of the day', async () => {
      const daily = (id: string, first: string, overrides: any) =>
        post(id, first, { intervalInDays: 1, ...overrides });
      const { run, messages } = setup(
        { report: true },
        {
          posts: [
            daily('1', '2026-12-01 12:00', { publishedAt: '2026-12-24 12:01' }),
            daily('2', '2026-12-01 23:00', { publishedAt: '2026-12-23 23:01' }),
            daily('3', '2026-12-01 19:00', { publishedAt: '2026-12-23 19:01' }),
            daily('4', '2026-12-01 18:00', {
              state: 'ERROR',
              publishedAt: '2026-12-23 18:01',
              updatedAt: '2026-12-24 18:02',
            }),
            // its chain ended two days ago
            daily('5', '2026-12-01 18:00', {
              state: 'ERROR',
              updatedAt: '2026-12-22 18:02',
            }),
            daily('6', '2026-12-23 18:00', {
              intervalInDays: 7,
              publishedAt: '2026-12-23 18:01',
            }),
          ],
          failed: [{ id: '4' }, { id: '5' }],
        }
      );

      await run('2026-12-24 22:30');

      expect(messages()[0].split('\n').slice(1)).toEqual([
        '✅ Merak Mo (YouTube): Bölüm 1',
        '❌ Merak Mo (YouTube): Bölüm 4 çıkmadı',
        '⏳ Merak Mo (YouTube): Bölüm 3 · saat 19.00, gecikti',
        '⏳ Merak Mo (YouTube): Bölüm 2 · saat 23.00',
      ]);
    });

    it('goes by the time a post really went out', async () => {
      const { run, messages } = setup(
        { report: true },
        {
          posts: [
            post('1', '2026-12-23 23:50', { publishedAt: '2026-12-24 00:20' }),
            post('2', '2026-12-24 23:50', { publishedAt: '2026-12-25 00:20' }),
            post('3', '2026-12-23 23:50', {
              state: 'ERROR',
              publishedAt: '2026-12-24 00:20',
            }),
          ],
          failed: [{ id: '3', online: true }],
        }
      );
      await run('2026-12-25 01:00');
      expect(messages()[0]).toContain('Bölüm 3 · yayında ama bir şey eksik');
      expect(messages()[0]).toContain('Bölüm 1');
      expect(messages()[0]).not.toContain('Bölüm 2');
    });

    it('reads the views a few at a time, for a minute at most', async () => {
      let running = 0;
      let most = 0;
      const viewsNow = jest.fn(async (_org: string, id: string) => {
        most = Math.max(most, ++running);
        await new Promise((resolve) =>
          setTimeout(resolve, id === '0' ? 10 * 60_000 : 25_000)
        );
        running--;
        if (id === '1') {
          throw new Error('platform');
        }
        return 5;
      });
      const { run, messages } = setup(
        { report: true },
        {
          posts: Array.from({ length: 12 }, (_, index) =>
            post(`${index}`, `2026-12-24 10:${10 + index}`)
          ),
          viewsNow,
        }
      );

      const done = run('2026-12-24 22:30');
      await jest.advanceTimersByTimeAsync(61_000);
      await done;

      const lines = messages()[0].split('\n').slice(1);
      expect(lines).toHaveLength(12);
      expect(most).toBeLessThanOrEqual(3);
      expect(lines[0]).toBe('✅ Merak Mo (YouTube): Bölüm 0');
      expect(lines[1]).toBe('✅ Merak Mo (YouTube): Bölüm 1');
      expect(lines[2]).toBe('✅ Merak Mo (YouTube): Bölüm 2 · 5 izlenme');

      // nobody is asked after the report went out
      const asked = viewsNow.mock.calls.length;
      await jest.advanceTimersByTimeAsync(10 * 60_000);
      expect(viewsNow).toHaveBeenCalledTimes(asked);
    });

    it('sends a refused report with the next run and asks nobody again', async () => {
      const send = jest
        .fn()
        .mockRejectedValueOnce(new Error('refused'))
        .mockResolvedValue(undefined);
      const { run, messages, postMetrics } = setup(
        { report: true },
        { posts: [post('1', '2026-12-24 12:00')], send }
      );
      await run('2026-12-24 22:30');
      await run('2026-12-24 22:35');
      await run('2026-12-24 22:40');
      expect(messages()).toHaveLength(2);
      expect(messages()[1]).toBe(messages()[0]);
      expect(postMetrics.viewsNow).toHaveBeenCalledTimes(1);
    });

    it('does not send a refused report that was switched off meanwhile', async () => {
      const send = jest
        .fn()
        .mockRejectedValueOnce(new Error('refused'))
        .mockResolvedValue(undefined);
      const { run, messages, activeChannels } = setup(
        { report: true, emptyDays: true },
        { posts: [post('1', '2026-12-24 12:00')], send }
      );
      await run('2026-12-24 22:30');
      const [channel] = await activeChannels.mock.results[0].value;
      activeChannels.mockResolvedValue([
        { ...channel, settings: { ...channel.settings, report: false } },
      ]);
      await run('2026-12-24 22:35');
      expect(messages()).toHaveLength(1);
    });
  });

  describe('empty days', () => {
    // from Friday 25 to Sunday 27
    const weeks = (time: string, dates: string[], overrides: any = {}) =>
      dates.map((date, index) =>
        post(
          `${date}-${overrides.channel || ''}${index}`,
          `${date} ${time}`,
          overrides
        )
      );
    const fridays = ['2026-11-27', '2026-12-04', '2026-12-11', '2026-12-18'];
    const saturdays = ['2026-11-28', '2026-12-05', '2026-12-12', '2026-12-19'];
    const lines = (messages: string[]) =>
      messages.flatMap((p) => p.split('\n').slice(1));

    it('is alone when the report is off, at its time', async () => {
      const { run, messages, postMetrics } = setup(
        { emptyDays: true },
        {
          posts: [
            ...weeks('18:00', saturdays),
            post('today', '2026-12-24 18:00'),
          ],
        }
      );
      await run('2026-12-24 22:00');
      expect(messages()).toEqual([]);
      await run('2026-12-24 22:30');
      await run('2026-12-24 22:35');
      expect(messages()).toEqual([
        'Boş günler\nMerak Mo (YouTube): 26 Aralık Cumartesi',
      ]);
      expect(postMetrics.viewsNow).not.toHaveBeenCalled();
    });

    it('stands under the report, or alone on a day without posts', async () => {
      const posts = weeks('18:00', saturdays);
      const both = { report: true, emptyDays: true };
      const quiet = setup(both, { posts });
      await quiet.run('2026-12-24 22:30');
      expect(quiet.messages()[0]).toBe(
        'Boş günler\nMerak Mo (YouTube): 26 Aralık Cumartesi'
      );

      (ioRedis as any).data.clear();
      const busy = setup(both, {
        posts: [...posts, post('1', '2026-12-24 18:00')],
      });
      await busy.run('2026-12-24 22:30');
      expect(busy.messages()[0]).toBe(
        [
          'Günün raporu · 24 Aralık Perşembe',
          '✅ Merak Mo (YouTube): Bölüm 1',
          '',
          'Boş günler',
          'Merak Mo (YouTube): 26 Aralık Cumartesi',
        ].join('\n')
      );
    });

    it.each([
      ['on 3 of the last 4 same weekdays', saturdays.slice(1), true],
      ['on 2 of them', saturdays.slice(2), false],
      [
        'on 3 of them, one five weeks ago',
        ['2026-11-21', ...saturdays.slice(2)],
        false,
      ],
      ['twice on one of 2', ['2026-12-19', ...saturdays.slice(2)], false],
    ])('expects a post after some %s', async (_name, dates, expected) => {
      const { run, messages } = setup(
        { emptyDays: true },
        { posts: weeks('18:00', dates) }
      );
      await run('2026-12-24 22:30');
      expect(messages()).toHaveLength(expected ? 1 : 0);
    });

    it.each([
      [6, ['25 Aralık Cuma, 26 Aralık Cumartesi, 27 Aralık Pazar']],
      [5, []],
    ])('expects one after %s of the last 7 days', async (days, empty) => {
      const { run, messages } = setup(
        { emptyDays: true },
        {
          posts: weeks(
            '18:00',
            Array.from({ length: days }, (_, index) => `2026-12-${19 + index}`)
          ),
        }
      );
      await run('2026-12-24 22:30');
      expect(lines(messages())).toEqual(
        empty.map((p) => `Merak Mo (YouTube): ${p}`)
      );
    });

    it('is not empty with a post in the queue, a draft is mentioned', async () => {
      const { run, messages } = setup(
        { emptyDays: true },
        {
          posts: [
            ...weeks('18:00', [...fridays, ...saturdays]),
            ...weeks('18:00', [...fridays, ...saturdays], { channel: 'photo' }),
            post('q', '2026-12-25 23:59', { state: 'QUEUE' }),
            post('d', '2026-12-26 09:00', { state: 'DRAFT' }),
          ],
        }
      );
      await run('2026-12-24 22:30');
      expect(lines(messages())).toEqual([
        'Merak Mo (YouTube): 26 Aralık Cumartesi (taslak var)',
        'Merak Mo (Instagram): 25 Aralık Cuma, 26 Aralık Cumartesi',
      ]);
    });

    it('knows the coming occurrences of a repeating post', async () => {
      const { run, messages } = setup(
        { emptyDays: true },
        {
          posts: [
            post('r', '2026-11-28 18:00', {
              intervalInDays: 7,
              publishedAt: '2026-12-19 18:01',
            }),
            // it failed on Friday, so its chain ended
            post('f', '2026-11-20 18:00', {
              intervalInDays: 7,
              state: 'ERROR',
              updatedAt: '2026-12-18 18:01',
            }),
          ],
        }
      );
      await run('2026-12-24 22:30');
      expect(lines(messages())).toEqual(['Merak Mo (YouTube): 25 Aralık Cuma']);
    });

    // the comment under it was refused, the post itself is there
    it('counts a post that went online with an error', async () => {
      const failed = (publishedAt?: string) =>
        weeks('23:50', saturdays, { state: 'ERROR' }).map((p) => ({
          ...p,
          publishedAt: publishedAt
            ? new Date(+p.publishDate + 60_000)
            : new Date(+p.publishDate - 60_000),
        }));
      const online = setup({ emptyDays: true }, { posts: failed('after') });
      await online.run('2026-12-24 22:30');
      expect(lines(online.messages())).toEqual([
        'Merak Mo (YouTube): 26 Aralık Cumartesi',
      ]);

      (ioRedis as any).data.clear();
      // it was there once and failed when it was planned again
      const not = setup({ emptyDays: true }, { posts: failed() });
      await not.run('2026-12-24 22:30');
      expect(not.messages()).toEqual([]);
    });

    it('leaves out the chat itself and a disabled channel', async () => {
      const { run, messages } = setup(
        { emptyDays: true },
        {
          posts: [
            ...weeks('18:00', saturdays, { channel: 'chat' }),
            ...weeks('18:00', saturdays, { channel: 'gone' }),
          ],
        }
      );
      await run('2026-12-24 22:30');
      expect(messages()).toEqual([]);
    });

    it('counts from the reported day at 00:15', async () => {
      const { run, messages } = setup(
        { emptyDays: true, time: '00:15' },
        { posts: weeks('18:00', fridays) }
      );
      await run('2026-12-25 00:15');
      expect(lines(messages())).toEqual(['Merak Mo (YouTube): 25 Aralık Cuma']);
    });
  });

  describe('alarms', () => {
    const number = (overrides: any = {}) => ({
      id: '12',
      integrationId: 'video',
      hours: 6,
      publishedAt: at('2026-12-24 12:00'),
      views: 1240,
      usual: 300,
      earlier: 5,
      ...overrides,
    });
    const both = { takeoff: true, slowStart: true };

    it('tells once that an episode takes off', async () => {
      const { run, messages, postMetrics } = setup(both, {
        usual: [number(), number({ hours: 24, views: 9000 })],
      });
      await run('2026-12-24 18:05');
      await run('2026-12-24 18:10');
      expect(messages()).toEqual([
        '🚀 Merak Mo (YouTube): Bölüm 12 yükselişte\n6 saatte 1.240 izlenme, bu kanalda genelde 300',
      ]);
      expect(postMetrics.newAgainstUsual).toHaveBeenCalledWith(
        'org-1',
        [6, 24],
        at('2026-12-24 12:05')
      );
    });

    it('tells it again only for a new publication', async () => {
      const { run, messages, postMetrics } = setup(both, { usual: [number()] });
      await run('2026-12-24 18:05');
      postMetrics.newAgainstUsual.mockResolvedValue([
        number({ hours: 24, views: 9000 }),
      ]);
      await run('2026-12-25 12:05');
      expect(messages()).toHaveLength(1);
      postMetrics.newAgainstUsual.mockResolvedValue([
        number({ publishedAt: at('2026-12-25 12:00') }),
      ]);
      await run('2026-12-25 18:05');
      expect(messages()).toHaveLength(2);
    });

    it.each([
      ['2 times the usual', { views: 200, usual: 100 }, 2, '🚀'],
      ['a little less', { views: 199, usual: 100 }, 2, null],
      ['the factor of the settings', { views: 290, usual: 100 }, 3, null],
      ['a lower factor', { views: 150, usual: 100 }, 1.5, '🚀'],
      ['fewer than 50 more', { views: 89, usual: 40 }, 2, null],
      ['50 more', { views: 90, usual: 40 }, 2, '🚀'],
      ['too few earlier posts', { earlier: 4 }, 2, null],
      ['half of the usual', { views: 50, usual: 100 }, 2, '🐢'],
      ['a little more than half', { views: 51, usual: 100 }, 2, null],
      ['a usual under 50', { views: 0, usual: 49 }, 2, null],
      ['a usual of 50', { views: 25, usual: 50 }, 2, '🐢'],
      ['a slow one at 24 hours', { views: 5, usual: 100, hours: 24 }, 2, null],
      ['a slow one with 4 earlier', { views: 5, earlier: 4 }, 2, null],
      ['the chat itself', { integrationId: 'chat' }, 2, null],
      ['no usual', { usual: null }, 2, null],
    ])('looks at %s', async (_name, overrides, factor, sign) => {
      const { run, messages } = setup(
        { ...both, factor },
        { usual: [number(overrides)] }
      );
      await run('2026-12-24 18:05');
      expect(messages().map((p) => p.split(' ')[0])).toEqual(
        sign ? [sign] : []
      );
    });

    it('has a switch for each', async () => {
      const usual = [number(), number({ id: '13', views: 20 })];
      const takeoff = setup({ takeoff: true }, { usual });
      await takeoff.run('2026-12-24 18:05');
      expect(takeoff.messages()).toHaveLength(1);
      expect(takeoff.messages()[0]).not.toContain('Bölüm 13');

      const slow = setup({ slowStart: true }, { usual });
      await slow.run('2026-12-24 18:05');
      expect(slow.messages()).toEqual([
        '🐢 Merak Mo (YouTube): Bölüm 13 yavaş başladı\n6 saatte 20 izlenme, bu kanalda genelde 300',
      ]);
    });
  });

  describe('problems', () => {
    it('tells once which posts failed in the last day', async () => {
      const { run, messages, postsService } = setup(
        { problems: true },
        {
          failed: [
            { id: '1', code: 'reconnect', reason: 'English' },
            { id: '2', online: true },
          ],
        }
      );
      await run('2026-12-24 21:05');
      await run('2026-12-24 21:10');
      expect(messages()).toEqual([
        [
          '❌ Merak Mo (YouTube): Bölüm 1 çıkmadı: kanalın yeniden bağlanması gerekiyor',
          '',
          '⚠️ Merak Mo (YouTube): Bölüm 2 · yayında ama bir şey eksik',
        ].join('\n'),
      ]);
      expect(postsService.getFailedPosts).toHaveBeenCalledWith('org-1', {
        updatedAt: { gte: at('2026-12-23 21:05') },
      });
    });

    it('tells the same failure of another try', async () => {
      const failed = [{ id: '1', failedAt: at('2026-12-24 21:00') }];
      const { run, messages } = setup({ problems: true }, { failed });
      await run('2026-12-24 21:05');
      failed[0].failedAt = at('2026-12-24 21:08');
      await run('2026-12-24 21:10');
      await run('2026-12-24 21:15');
      expect(messages()).toHaveLength(2);
      expect(messages()[1]).toBe(messages()[0]);
    });

    // its row in the error log, which has the time, is written after the post
    it('leaves a failure of this minute for the next run', async () => {
      const failed = [{ id: '1', failedAt: at('2026-12-24 21:05') }];
      const { run, messages } = setup({ problems: true }, { failed });
      await run('2026-12-24 21:05');
      expect(messages()).toEqual([]);
      await run('2026-12-24 21:10');
      expect(messages()).toHaveLength(1);
    });

    // the server was away, or the post was edited long after it failed
    it('tells a failure of the last day, not an older one', async () => {
      const { run, messages } = setup(
        { problems: true },
        {
          failed: [
            { id: '1', failedAt: at('2026-12-23 21:10') },
            { id: '2', failedAt: at('2026-12-23 21:00') },
          ],
        }
      );
      await run('2026-12-24 21:05');
      expect(messages()).toEqual([
        expect.stringMatching(/^❌ Merak Mo \(YouTube\): Bölüm 1 çıkmadı$/),
      ]);
    });

    it('tells nothing that failed before it was switched on', async () => {
      const { run, messages, postsService } = setup(
        { problems: true },
        {
          since: '2026-12-24 21:00',
          failed: [
            { id: '1', failedAt: at('2026-12-24 20:59') },
            { id: '2', failedAt: at('2026-12-24 21:01') },
          ],
        }
      );
      await run('2026-12-24 21:05');
      expect(messages()).toHaveLength(1);
      expect(messages()[0]).not.toContain('Bölüm 1');
      expect(postsService.getFailedPosts).toHaveBeenCalledWith('org-1', {
        updatedAt: { gte: at('2026-12-24 21:00') },
      });
    });

    it('begins with its first run when it was on before the update', async () => {
      const failed = [{ id: '1', failedAt: at('2026-12-24 21:00') }];
      const { run, messages } = setup(
        { problems: true },
        { since: null, failed }
      );
      await run('2026-12-24 21:05');
      expect(messages()).toEqual([]);
      failed.push({ id: '2', failedAt: at('2026-12-24 21:07') });
      await run('2026-12-24 21:10');
      expect(messages()).toHaveLength(1);
      expect(messages()[0]).not.toContain('Bölüm 1');
    });

    it('tries a refused message again', async () => {
      const send = jest
        .fn()
        .mockRejectedValueOnce(new Error('refused'))
        .mockResolvedValue(undefined);
      const { run } = setup(
        { problems: true },
        { failed: [{ id: '1' }], send }
      );
      await run('2026-12-24 21:05');
      await run('2026-12-24 21:10');
      await run('2026-12-24 21:15');
      expect(send).toHaveBeenCalledTimes(2);
    });
  });

  it('goes on when a part or an organization fails', async () => {
    const { run, sendNotification, postsService, postMetrics } = setup(
      { report: true, takeoff: true, problems: true },
      {
        organizations: ['org-1', 'org-2'],
        posts: [post('1', '2026-12-24 12:00')],
        failed: [{ id: '1' }],
      }
    );
    postsService.getFailedPosts.mockRejectedValueOnce(new Error('database'));
    postMetrics.newAgainstUsual.mockRejectedValue(new Error('database'));

    await run('2026-12-24 22:30');

    expect(
      sendNotification.mock.calls.map(([org, , text]) => [
        org,
        text.split(' ')[0],
      ])
    ).toEqual([
      ['org-2', '❌'],
      ['org-1', 'Günün'],
      ['org-2', 'Günün'],
    ]);
    expect(error).toHaveBeenCalledTimes(3);
  });
});
