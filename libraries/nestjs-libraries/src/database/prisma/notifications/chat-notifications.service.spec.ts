import { HttpException } from '@nestjs/common';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import { ChatNotificationsService } from '@gitroom/nestjs-libraries/database/prisma/notifications/chat-notifications.service';
import { UnknownOutcome } from '@gitroom/nestjs-libraries/integrations/social.abstract';

jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service',
  () => ({ IntegrationService: class {} })
);
jest.mock('@gitroom/nestjs-libraries/integrations/integration.manager', () => ({
  IntegrationManager: class {},
}));
jest.mock('isomorphic-dompurify', () => ({
  __esModule: true,
  default: { addHook: jest.fn(), sanitize: (value: string) => value },
}));

// like the one of the integration service
const inTime = (work: Promise<unknown>, seconds: number, late?: Error) => {
  let timer: NodeJS.Timeout;
  return Promise.race([
    work,
    new Promise((_, reject) => {
      timer = setTimeout(
        () => reject(late || new Error('late')),
        seconds * 1000
      );
    }),
  ]).finally(() => clearTimeout(timer));
};

describe('ChatNotificationsService', () => {
  const settings = {
    report: true,
    time: '21:15',
    takeoff: true,
    factor: 2.5,
    slowStart: false,
    emptyDays: true,
    problems: true,
  };
  const verified = {
    title: 'Verified',
    description: 'Is it a verified user?',
    type: 'checkbox',
    value: true,
  };

  const channel = (id: string, overrides: Record<string, any> = {}) => ({
    id,
    organizationId: 'org-1',
    name: `Name ${id}`,
    customName: null as string | null,
    picture: `https://cdn/${id}.jpg`,
    providerIdentifier: 'chat',
    disabled: false,
    refreshNeeded: false,
    inBetweenSteps: false,
    deletedAt: null as Date | null,
    additionalSettings: '[]' as string | null,
    ...overrides,
  });

  const setup = (
    channels = [channel('1'), channel('2')],
    options: {
      send?: jest.Mock;
      posts?: Record<string, any>[];
    } = {}
  ) => {
    const posts = (options.posts || []).map((post) => ({
      batchId: null as string | null,
      content: '<p>Episode</p>',
      settings: '{}',
      integration: {
        name: 'Merak Mo',
        customName: null as string | null,
        providerIdentifier: 'video',
      },
      ...post,
    })) as any[];
    const repository = {
      getChannels: jest.fn(async (org: string, providers: string[]) =>
        channels.filter(
          (p) =>
            p.organizationId === org &&
            !p.deletedAt &&
            providers.includes(p.providerIdentifier)
        )
      ),
      getMarkedChannels: jest.fn(async (org: string, marker: string) =>
        channels.filter(
          (p) =>
            p.organizationId === org && p.additionalSettings?.includes(marker)
        )
      ),
      getActiveChannels: jest.fn(
        async (marker: string, providers: string[], orgs?: string[]) =>
          channels.filter(
            (p) =>
              (!orgs || orgs.includes(p.organizationId)) &&
              providers.includes(p.providerIdentifier) &&
              p.additionalSettings?.includes(marker) &&
              !p.deletedAt &&
              !p.disabled &&
              !p.refreshNeeded &&
              !p.inBetweenSteps
          )
      ),
      saveAdditionalSettings: jest.fn(
        async (
          org: string,
          list: { id: string; additionalSettings: string }[]
        ) => {
          list.forEach(({ id, additionalSettings }) =>
            Object.assign(
              channels.find((p) => p.id === id && p.organizationId === org)!,
              { additionalSettings }
            )
          );
        }
      ),
      getPostTexts: jest.fn(async (_org: string, ids: string[]) =>
        posts.filter((p) => ids.includes(p.id))
      ),
      getBatchSettings: jest.fn(async (_org: string, batches: string[]) =>
        posts.filter((p) => batches.includes(p.batchId))
      ),
    };
    const sendNotification =
      options.send || jest.fn().mockResolvedValue(undefined);
    const names: Record<string, any> = {
      chat: {
        name: 'Chat',
        sendNotification: jest.fn(),
        maxLength: () => 4096,
      },
      video: { name: 'Video\n(Business)', maxLength: () => 100 },
    };
    const service = new ChatNotificationsService(
      repository as any,
      { sendNotification, inTime } as any,
      {
        getAllowedSocialsIntegrations: () => Object.keys(names),
        getSocialIntegration: (identifier: string) => names[identifier],
      } as any
    );
    return { service, repository, sendNotification, channels };
  };

  const items = (channel: { additionalSettings: string | null }) =>
    JSON.parse(channel.additionalSettings || '[]') as {
      title: string;
      description: string;
      type: string;
      value: any;
    }[];

  const code = (promise: Promise<unknown>) =>
    promise.then(
      () => undefined,
      (err: any) => ({ status: err.getStatus?.(), ...err.getResponse?.() })
    );

  const runCron = process.env.RUN_CRON;
  let error: jest.SpyInstance;

  beforeEach(() => {
    error = jest.spyOn(console, 'error').mockImplementation();
    process.env.RUN_CRON = 'true';
  });

  afterEach(() => {
    (ioRedis as any).data.clear();
    jest.useRealTimers();
    jest.restoreAllMocks();
    if (runCron === undefined) {
      delete process.env.RUN_CRON;
    } else {
      process.env.RUN_CRON = runCron;
    }
  });

  describe('settings', () => {
    it('is off by default and shows the channels that can be chosen', async () => {
      const { service } = setup([
        channel('1', { customName: 'Mine', disabled: true }),
        channel('2', { refreshNeeded: true }),
        channel('3', { inBetweenSteps: true }),
        channel('4', { token: 'secret' }),
        channel('5', { providerIdentifier: 'video' }),
        channel('6', { deletedAt: new Date() }),
        channel('7', { organizationId: 'org-2' }),
      ]);

      const answer = await service.get('org-1');

      expect(answer).toEqual({
        channel: null,
        report: false,
        time: '22:30',
        takeoff: false,
        factor: 2,
        slowStart: false,
        emptyDays: false,
        problems: false,
        scheduler: true,
        platforms: ['Chat'],
        channels: [
          ['1', 'Mine', 'disabled'],
          ['2', 'Name 2', 'reconnect'],
          ['3', 'Name 3', 'reconnect'],
          ['4', 'Name 4', undefined],
        ].map(([id, name, problem]) => ({
          id,
          name,
          picture: `https://cdn/${id}.jpg`,
          identifier: 'chat',
          problem,
        })),
      });
      expect(JSON.stringify(answer)).not.toContain('secret');
    });

    it('says that the server does not run its jobs', async () => {
      delete process.env.RUN_CRON;
      const { service } = setup();
      expect(await service.get('org-1')).toMatchObject({ scheduler: false });
    });

    it('keeps them on the channel in the format of its other settings', async () => {
      const { service, channels, repository } = setup([
        channel('1', { additionalSettings: JSON.stringify([verified]) }),
        channel('2'),
      ]);

      const saved = await service.save('org-1', { channel: '1', ...settings });

      expect(saved).toMatchObject({ channel: '1', ...settings });
      expect(await service.get('org-1')).toEqual(saved);
      const [first, ...own] = items(channels[0]);
      expect(first).toEqual(verified);
      expect(own).toHaveLength(7);
      for (const item of own) {
        expect(item).toEqual({
          title: expect.any(String),
          description: expect.any(String),
          // the settings window of the channel does not show it
          type: 'hidden',
          value: expect.anything(),
        });
      }
      // the other channels are not written
      expect(repository.saveAdditionalSettings.mock.calls[0][1]).toHaveLength(
        1
      );

      await service.save('org-1', { channel: '1', ...settings, time: '20:00' });
      expect(items(channels[0])).toHaveLength(8);
    });

    it('takes them off the channel before, also a deleted one', async () => {
      const { service, channels } = setup([
        channel('1', { additionalSettings: JSON.stringify([verified]) }),
        channel('2', { additionalSettings: null }),
        channel('3', { organizationId: 'org-2' }),
      ]);
      await service.save('org-1', { channel: '1', ...settings });
      await service.save('org-2', { channel: '3', ...settings });
      channels[0].deletedAt = new Date();

      await service.save('org-1', { channel: '2', ...settings });

      expect(items(channels[0])).toEqual([verified]);
      expect(items(channels[1])).toHaveLength(7);
      expect(items(channels[2])).toHaveLength(7);
    });

    it('is off again without a channel', async () => {
      const { service, channels } = setup();
      await service.save('org-1', { channel: '1', ...settings });

      expect(
        await service.save('org-1', { channel: null, ...settings })
      ).toMatchObject({ channel: null, report: false, time: '22:30' });
      expect(items(channels[0])).toEqual([]);
    });

    it.each([
      ['of another organization', '3'],
      ['that takes no notifications', '4'],
      ['that is not there', 'x'],
    ])('refuses a channel %s', async (_name, id) => {
      const { service, repository } = setup([
        channel('1'),
        channel('3', { organizationId: 'org-2' }),
        channel('4', { providerIdentifier: 'video' }),
      ]);

      expect(
        await code(service.save('org-1', { channel: id, ...settings }))
      ).toMatchObject({ status: 404, code: 'channel_not_found' });
      expect(repository.saveAdditionalSettings).not.toHaveBeenCalled();
    });

    it('takes the usual value for one that is not there', async () => {
      const { service, channels } = setup();
      await service.save('org-1', { channel: '1', ...settings });
      channels[0].additionalSettings = JSON.stringify(
        items(channels[0]).filter((item) => !/time/.test(item.title))
      );

      expect(await service.get('org-1')).toMatchObject({
        ...settings,
        time: '22:30',
        factor: 2,
      });

      channels[0].additionalSettings = 'not json';
      expect(await service.get('org-1')).toMatchObject({ channel: null });
    });

    it('tells the problems from the moment they are switched on', async () => {
      jest.useFakeTimers();
      const { service } = setup();
      const save = (time: string, problems: boolean, channel = '1') => {
        jest.setSystemTime(new Date(time));
        return service.save('org-1', { ...settings, channel, problems });
      };
      const since = async (time: string) => {
        jest.setSystemTime(new Date(time));
        return (await service.problemsSince('org-1')).toISOString();
      };

      await save('2026-12-01T10:00:00.000Z', true);
      expect(await since('2026-12-01T10:05:00.000Z')).toBe(
        '2026-12-01T10:00:00.000Z'
      );
      // another change, or another channel, is not a new beginning
      await save('2026-12-02T10:00:00.000Z', true, '2');
      expect(await since('2026-12-02T10:05:00.000Z')).toBe(
        '2026-12-01T10:00:00.000Z'
      );
      await save('2026-12-03T10:00:00.000Z', false);
      await save('2026-12-04T10:00:00.000Z', true);
      expect(await since('2026-12-04T10:05:00.000Z')).toBe(
        '2026-12-04T10:00:00.000Z'
      );
    });

    it('begins now when nobody knows since when they are on', async () => {
      jest.useFakeTimers();
      const { service } = setup();
      const now = new Date('2026-12-01T10:00:00.000Z');
      jest.setSystemTime(now);
      expect(await service.problemsSince('org-1')).toEqual(now);

      // every look keeps it for another 30 days
      for (const day of ['2026-12-25', '2027-01-20', '2027-02-15']) {
        jest.setSystemTime(new Date(`${day}T10:00:00.000Z`));
        expect(await service.problemsSince('org-1')).toEqual(now);
      }
      expect(await service.problemsSince('org-2')).not.toEqual(now);
    });

    // every member can save the settings window of a channel
    it('takes nothing that the settings window of a channel stored', async () => {
      const { service, channels } = setup();
      await service.save('org-1', { channel: '2', ...settings });
      channels[0].additionalSettings = JSON.stringify(
        items(channels[1]).map((item) => ({ ...item, type: 'checkbox' }))
      );

      expect(await service.get('org-1')).toMatchObject({ channel: '2' });
      expect(await service.activeChannels()).toMatchObject([{ id: '2' }]);
    });
  });

  describe('activeChannels', () => {
    it('gives every organization with a channel that works once', async () => {
      const { service, channels, repository } = setup([
        channel('1'),
        channel('2', { organizationId: 'org-2' }),
        channel('3', { organizationId: 'org-3' }),
      ]);
      await service.save('org-1', { channel: '1', ...settings });
      await service.save('org-2', { channel: '2', ...settings });
      await service.save('org-3', { channel: '3', ...settings });
      channels[1].refreshNeeded = true;

      expect(await service.activeChannels()).toEqual([
        { id: '1', organizationId: 'org-1', maxLength: 4096, settings },
        { id: '3', organizationId: 'org-3', maxLength: 4096, settings },
      ]);
      expect(await service.activeChannels(['org-3'])).toHaveLength(1);
      expect(repository.getActiveChannels).toHaveBeenCalledTimes(2);
    });
  });

  describe('sending', () => {
    const active = {
      id: '1',
      organizationId: 'org-1',
      maxLength: 4096,
      settings,
    };

    it('tells every message once', async () => {
      const { service, sendNotification } = setup();
      const one = { key: 'problem:1', text: 'Bir' };

      await service.tell(active, [one]);
      await service.tell(active, [one, { key: 'problem:2', text: 'İki' }]);
      await service.tell(active, [one]);

      expect(sendNotification.mock.calls).toEqual([
        ['org-1', '1', 'Bir'],
        ['org-1', '1', 'İki'],
      ]);
    });

    it('sends what came in together as one message', async () => {
      const { service, sendNotification } = setup();
      await service.tell(active, [
        { key: 'a', text: 'Bir' },
        { key: 'b', text: 'İki' },
      ]);
      expect(sendNotification).toHaveBeenCalledTimes(1);
      expect(sendNotification.mock.calls[0][2]).toBe('Bir\n\nİki');
    });

    it('sends it once when two workers look at the same moment', async () => {
      const { service, sendNotification } = setup();
      const messages = [{ key: 'a', text: 'Bir' }];
      await Promise.all([
        service.tell(active, messages),
        service.tell(active, messages),
      ]);
      expect(sendNotification).toHaveBeenCalledTimes(1);
    });

    it('gives the claims back after a refusal, the next run tries again', async () => {
      const send = jest
        .fn()
        .mockRejectedValueOnce(
          new HttpException({ code: 'notification_refused' }, 400)
        )
        .mockResolvedValue(undefined);
      const { service } = setup(undefined, { send });
      const messages = [
        { key: 'a', text: 'Bir' },
        { key: 'b', text: 'İki' },
      ];

      expect(await service.tell(active, messages)).toBe('refused');
      expect(await service.tell(active, messages)).toBe('sent');
      expect(send).toHaveBeenCalledTimes(2);
    });

    it('does not repeat a message the platform may have', async () => {
      const send = jest.fn().mockRejectedValue(new UnknownOutcome('chat', ''));
      const { service } = setup(undefined, { send });

      expect(await service.tell(active, [{ key: 'a', text: 'Bir' }])).toBe(
        'unknown'
      );
      await service.tell(active, [{ key: 'a', text: 'Bir' }]);
      expect(send).toHaveBeenCalledTimes(1);
    });

    it('waits 15 seconds and takes the message for sent', async () => {
      jest.useFakeTimers();
      let refuse: (err: Error) => void;
      const send = jest.fn(
        () => new Promise<void>((_, reject) => (refuse = reject))
      );
      const { service } = setup(undefined, { send });
      const messages = [{ key: 'a', text: 'Bir' }];

      const told = service.tell(active, messages);
      await jest.advanceTimersByTimeAsync(15_000);
      expect(await told).toBe('unknown');
      await service.tell(active, messages);
      expect(send).toHaveBeenCalledTimes(1);

      // the refusal came late, but it came
      refuse!(new Error('refused'));
      await jest.advanceTimersByTimeAsync(0);
      service.tell(active, messages);
      await jest.advanceTimersByTimeAsync(0);
      expect(send).toHaveBeenCalledTimes(2);
    });

    it('sends nothing late when Redis was away, the next run does', async () => {
      jest.useFakeTimers();
      const { service, sendNotification } = setup();
      const messages = [{ key: 'a', text: 'Bir' }];
      const set = ioRedis.set.bind(ioRedis) as any;
      let back: () => void;
      jest
        .spyOn(ioRedis, 'set')
        .mockImplementationOnce(((...args: any[]) =>
          new Promise<void>((resolve) => (back = resolve)).then(() =>
            set(...args)
          )) as any);

      const told = service.tell(active, messages);
      await jest.advanceTimersByTimeAsync(15_000);
      expect(await told).toBe('unknown');
      back!();
      await jest.advanceTimersByTimeAsync(0);
      expect(sendNotification).not.toHaveBeenCalled();

      expect(await service.tell(active, messages)).toBe('sent');
      expect(sendNotification).toHaveBeenCalledTimes(1);
    });

    // the address of a bot has its token in it
    it('writes no text of an error to the log', async () => {
      const send = jest
        .fn()
        .mockRejectedValue(new Error('https://api/bot123:secret/send failed'));
      const { service } = setup(undefined, { send });

      await service.tell(active, [{ key: 'a', text: 'Bir' }]);

      expect(error).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(error.mock.calls)).not.toContain('secret');
    });

    it('cuts a long message at a line and says how many are left out', async () => {
      const { service, sendNotification } = setup();
      const text = Array.from({ length: 9 }, (_, i) => `Satır ${i + 1} 12345`);

      await service.tell({ ...active, maxLength: 60 }, [
        { key: 'a', text: text.join('\n') },
      ]);

      expect(sendNotification.mock.calls[0][2]).toBe(
        [...text.slice(0, 3), '… 6 satır daha var'].join('\n')
      );
    });

    it('keeps a message of exactly the limit', async () => {
      const { service, sendNotification } = setup();
      const text = `${'a'.repeat(29)}\n${'b'.repeat(30)}`;
      await service.tell({ ...active, maxLength: 60 }, [{ key: 'a', text }]);
      expect(sendNotification.mock.calls[0][2]).toBe(text);
    });

    it('does not count the empty lines between the messages', async () => {
      const { service, sendNotification } = setup();
      const text = 'a'.repeat(20);
      await service.tell(
        { ...active, maxLength: 62 },
        ['1', '2', '3', '4'].map((key) => ({ key, text }))
      );
      expect(sendNotification.mock.calls[0][2]).toBe(
        `${text}\n\n${text}\n… 2 satır daha var`
      );
    });

    // the emoji are of two units, one of the limits falls into the middle
    it.each([40, 41])('cuts a line over a limit of %s', async (maxLength) => {
      const { service, sendNotification } = setup();
      const line = '😀'.repeat(50);
      await service.tell({ ...active, maxLength }, [
        { key: 'a', text: line },
        { key: 'b', text: 'son' },
      ]);
      await service.tell({ ...active, maxLength }, [{ key: 'c', text: line }]);

      const [both, alone] = sendNotification.mock.calls.map((p) => p[2]);
      expect(both).toMatch(/^(😀)+…\n… 1 satır daha var$/u);
      expect(alone).toMatch(/^(😀)+…$/u);
      for (const text of [both, alone]) {
        expect(text.length).toBeLessThanOrEqual(maxLength);
        expect(text.length).toBeGreaterThan(maxLength - 2);
      }
    });

    it('sends a test to the saved channel', async () => {
      const { service, sendNotification } = setup();
      await service.save('org-1', { channel: '1', ...settings });

      expect(await service.test('org-1')).toEqual({ sent: true });
      await service.test('org-1');
      expect(sendNotification).toHaveBeenCalledTimes(2);
      expect(sendNotification.mock.calls[0].slice(0, 2)).toEqual([
        'org-1',
        '1',
      ]);
    });

    it.each([
      [
        'what the platform said',
        new HttpException(
          { code: 'notification_refused', message: 'chat not found' },
          400
        ),
        {
          status: 400,
          code: 'notification_refused',
          message: 'chat not found',
        },
      ],
      [
        'that nobody knows',
        new UnknownOutcome('chat', ''),
        { status: 503, code: 'notification_unknown' },
      ],
      [
        'no text of an error it does not know',
        new Error('https://api/bot123:secret/send failed'),
        {
          status: 503,
          code: 'notification_failed',
          message: 'The message could not be sent',
        },
      ],
    ])('answers a test with %s', async (_name, err, answer) => {
      const { service } = setup(undefined, {
        send: jest.fn().mockRejectedValue(err),
      });
      await service.save('org-1', { channel: '1', ...settings });
      expect(await code(service.test('org-1'))).toMatchObject(answer);
    });

    it('has no channel for a test before one is saved', async () => {
      const { service, sendNotification } = setup();
      expect(await code(service.test('org-1'))).toMatchObject({
        code: 'channel_not_found',
      });
      expect(sendNotification).not.toHaveBeenCalled();
    });
  });

  describe('labels', () => {
    it('names the channel and the episode like the scorecard', async () => {
      const { service } = setup(undefined, {
        posts: [
          { id: 'a', batchId: 'b1', settings: '{"title":"Bölüm 12"}' },
          { id: 'b', batchId: 'b1', content: 'Açıklama' },
          { id: 'c', content: '<p>İlk satır</p><p>ikinci satır</p>' },
          { id: 'd', content: `${'uzun metin '.repeat(20)}` },
          { id: 'e', content: '' },
        ].map((post, index) =>
          index
            ? post
            : {
                ...post,
                integration: {
                  name: 'Eski',
                  customName: 'Yeni\nad',
                  providerIdentifier: 'chat',
                },
              }
        ),
      });

      const labels = await service.labels('org-1', ['a', 'b', 'c', 'd', 'e']);

      expect(labels.a).toBe('Yeni ad (Chat): Bölüm 12');
      expect(labels.b).toBe('Merak Mo (Video): Bölüm 12');
      expect(labels.c).toBe('Merak Mo (Video): İlk satır ikinci satır');
      expect(labels.d.endsWith('…')).toBe(true);
      expect(labels.d.length).toBeLessThan(90);
      expect(labels.e).toBe('Merak Mo (Video): başlıksız gönderi');
    });

    it('keeps the text of the user as it is', async () => {
      const { service } = setup(undefined, {
        posts: [{ id: 'a', settings: '{"title":"*Kedi* <b>& köpek</b> _1_"}' }],
      });
      expect((await service.labels('org-1', ['a'])).a).toBe(
        'Merak Mo (Video): *Kedi* <b>& köpek</b> _1_'
      );
    });
  });

  describe('atRisk', () => {
    const post = (overrides: Record<string, any> = {}) => ({
      id: 'a',
      organizationId: 'org-1',
      publishDate: new Date('2026-12-24T20:15:00.000Z'),
      problems: ['the channel has to be reconnected'],
      ...overrides,
    });
    const posts = [
      { id: 'a', settings: '{"title":"Bölüm 12"}' },
      { id: 'b', settings: '{"title":"Bölüm 13"}' },
    ];

    it('tells once what will probably fail, when and why', async () => {
      const { service, sendNotification } = setup(undefined, { posts });
      await service.save('org-1', { channel: '1', ...settings });

      await service.atRisk([
        post(),
        post({
          id: 'b',
          problems: ['the file a.mp4 is missing', 'Only one video'],
        }),
      ]);
      await service.atRisk([post()]);

      expect(sendNotification).toHaveBeenCalledTimes(1);
      expect(sendNotification.mock.calls[0][2]).toBe(
        [
          '⚠️ Merak Mo (Video): Bölüm 12 çıkmayabilir · 24 Aralık 23.15',
          'Neden: kanalın yeniden bağlanması gerekiyor',
          '',
          '⚠️ Merak Mo (Video): Bölüm 13 çıkmayabilir · 24 Aralık 23.15',
          'Neden: a.mp4 dosyası bulunamıyor; Only one video',
        ].join('\n')
      );
    });

    it('tells it again when the problem or the date changed', async () => {
      const { service, sendNotification } = setup(undefined, { posts });
      await service.save('org-1', { channel: '1', ...settings });

      await service.atRisk([post()]);
      await service.atRisk([post({ problems: ['the channel is disabled'] })]);
      await service.atRisk([
        post({ publishDate: new Date('2026-12-24T21:15:00.000Z') }),
      ]);

      expect(sendNotification).toHaveBeenCalledTimes(3);
      expect(sendNotification.mock.calls[2][2]).toContain('25 Aralık 00.15');
    });

    it('says nothing without the switch or a channel', async () => {
      const { service, sendNotification, repository } = setup(undefined, {
        posts,
      });
      await service.atRisk([post()]);
      await service.save('org-1', {
        channel: '1',
        ...settings,
        problems: false,
      });
      await service.atRisk([post()]);
      await service.atRisk([post({ organizationId: 'org-2' })]);
      expect(sendNotification).not.toHaveBeenCalled();

      repository.getActiveChannels.mockClear();
      await service.atRisk([]);
      expect(repository.getActiveChannels).not.toHaveBeenCalled();
    });

    it('goes on with the other organizations when one fails', async () => {
      const { service, sendNotification, repository } = setup(
        [channel('1'), channel('2', { organizationId: 'org-2' })],
        { posts }
      );
      await service.save('org-1', { channel: '1', ...settings });
      await service.save('org-2', { channel: '2', ...settings });
      repository.getPostTexts.mockRejectedValueOnce(new Error('database'));

      await service.atRisk([
        post(),
        post({ id: 'b', organizationId: 'org-2' }),
      ]);

      expect(sendNotification.mock.calls.map(([org]) => org)).toEqual([
        'org-2',
      ]);
    });

    it.each([
      ['the lookup fails', () => Promise.reject(new Error('database'))],
      ['the lookup never ends', () => new Promise<never>(() => undefined)],
    ])('lets the caller go on when %s', async (_name, lookup) => {
      jest.useFakeTimers();
      const { service, repository } = setup();
      repository.getActiveChannels.mockImplementation(lookup);

      const told = service.atRisk([post()]);
      await jest.advanceTimersByTimeAsync(15_000);
      await expect(told).resolves.toBeUndefined();
    });

    it('waits 15 seconds for all the organizations together', async () => {
      const send = jest.fn(() => new Promise<never>(() => undefined));
      const { service } = setup(
        [channel('1'), channel('2', { organizationId: 'org-2' })],
        { posts, send }
      );
      await service.save('org-1', { channel: '1', ...settings });
      await service.save('org-2', { channel: '2', ...settings });
      jest.useFakeTimers();

      const told = service.atRisk([
        post(),
        post({ id: 'b', organizationId: 'org-2' }),
      ]);
      await jest.advanceTimersByTimeAsync(15_000);
      await expect(told).resolves.toBeUndefined();
      expect(send).toHaveBeenCalledTimes(2);
    });
  });
});
