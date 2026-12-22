import dayjs from 'dayjs';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import {
  BadBody,
  RefreshToken,
  UnknownOutcome,
} from '@gitroom/nestjs-libraries/integrations/social.abstract';

jest.mock('@gitroom/helpers/utils/timer', () => ({
  timer: () => Promise.resolve(),
}));

// the storage and social providers load ES modules jest does not transform
jest.mock('@gitroom/nestjs-libraries/upload/upload.factory', () => ({
  UploadFactory: { createStorage: () => ({}) },
}));
jest.mock('@gitroom/nestjs-libraries/integrations/integration.manager', () => ({
  IntegrationManager: class {},
}));
jest.mock('@gitroom/nestjs-libraries/redis/redis.service', () => ({
  ioRedis: { get: jest.fn(), set: jest.fn(), del: jest.fn() },
}));

describe('IntegrationService.uploadCaptions', () => {
  const captions = {
    srt: '1\n00:00:00,000 --> 00:00:02,000\nMerhaba\n',
    language: 'tr',
  };

  const setup = (
    integration: Record<string, any> | null,
    provider: Record<string, any> | undefined,
    refreshed: false | { accessToken: string } = { accessToken: 'fresh' }
  ) => {
    const repository = {
      getActiveIntegrationById: jest.fn().mockResolvedValue(integration),
    };
    const manager = {
      getSocialIntegration: jest.fn().mockReturnValue(provider),
    };
    const refresh = { refresh: jest.fn().mockResolvedValue(refreshed) };
    const service = new IntegrationService(
      repository as any,
      {} as any,
      manager as any,
      {} as any,
      refresh as any,
      {} as any,
      {} as any
    );
    return { service, repository, refresh };
  };

  const channel = (overrides: Record<string, any> = {}) => ({
    id: 'channel-1',
    providerIdentifier: 'youtube',
    token: 'stored',
    tokenExpiration: dayjs().add(1, 'hour').toDate(),
    disabled: false,
    refreshNeeded: false,
    inBetweenSteps: false,
    ...overrides,
  });

  it('uploads with the stored token of the channel', async () => {
    const provider = {
      uploadCaptions: jest.fn().mockResolvedValue('uploaded'),
    };
    const integration = channel();
    const { service, repository, refresh } = setup(integration, provider);

    const result = await service.uploadCaptions(
      'channel-1',
      'video-1',
      captions
    );

    expect(result).toBe('uploaded');
    expect(repository.getActiveIntegrationById).toHaveBeenCalledWith(
      'channel-1',
      undefined
    );
    expect(provider.uploadCaptions).toHaveBeenCalledWith(
      'stored',
      'video-1',
      captions,
      integration
    );
    expect(refresh.refresh).not.toHaveBeenCalled();
  });

  it('looks the channel up in the organization of the post', async () => {
    const provider = {
      uploadCaptions: jest.fn().mockResolvedValue('uploaded'),
    };
    const { service, repository } = setup(channel(), provider);

    await service.uploadCaptions('channel-1', 'video-1', captions, 'org-1');

    expect(repository.getActiveIntegrationById).toHaveBeenCalledWith(
      'channel-1',
      'org-1'
    );
  });

  it('refreshes an expired token first', async () => {
    const provider = {
      uploadCaptions: jest.fn().mockResolvedValue('uploaded'),
    };
    const { service, refresh } = setup(
      channel({ tokenExpiration: dayjs().subtract(1, 'minute').toDate() }),
      provider
    );

    await service.uploadCaptions('channel-1', 'video-1', captions);

    expect(refresh.refresh).toHaveBeenCalledTimes(1);
    expect(refresh.refresh).toHaveBeenCalledWith(expect.anything(), '', true);
    expect(provider.uploadCaptions.mock.calls[0][0]).toBe('fresh');
  });

  it('keeps the stored token of a provider that is never refreshed before a call', async () => {
    const provider = {
      noRefreshBeforeCall: true,
      uploadCaptions: jest.fn().mockResolvedValue('uploaded'),
    };
    const { service, refresh } = setup(
      channel({
        providerIdentifier: 'facebook',
        tokenExpiration: dayjs().subtract(1, 'day').toDate(),
      }),
      provider
    );

    await service.uploadCaptions('channel-1', 'video-1', captions);

    expect(refresh.refresh).not.toHaveBeenCalled();
    expect(provider.uploadCaptions.mock.calls[0][0]).toBe('stored');
  });

  it('stops when the expired token cannot be refreshed', async () => {
    const provider = { uploadCaptions: jest.fn() };
    const { service } = setup(
      channel({ tokenExpiration: dayjs().subtract(1, 'minute').toDate() }),
      provider,
      false
    );

    await expect(
      service.uploadCaptions('channel-1', 'video-1', captions)
    ).rejects.toThrow('reconnect');
    expect(provider.uploadCaptions).not.toHaveBeenCalled();
  });

  it('refuses a channel that has to be reconnected', async () => {
    const provider = { uploadCaptions: jest.fn() };
    const { service } = setup(channel({ refreshNeeded: true }), provider);

    await expect(
      service.uploadCaptions('channel-1', 'video-1', captions)
    ).rejects.toThrow('reconnect');
    expect(provider.uploadCaptions).not.toHaveBeenCalled();
  });

  it('refuses a channel whose platform takes no caption files', async () => {
    const { service } = setup(channel({ providerIdentifier: 'x' }), {});

    await expect(
      service.uploadCaptions('channel-1', 'video-1', captions)
    ).rejects.toThrow('x channels take no caption files');
  });

  it('refuses an unknown channel', async () => {
    const { service } = setup(null, undefined);

    await expect(
      service.uploadCaptions('channel-1', 'video-1', captions)
    ).rejects.toThrow('Channel not found');
  });

  describe('tells the screen why it refused', () => {
    const refusal = async (promise: Promise<unknown>) => {
      const err: any = await promise.catch((e) => e);
      return { status: err?.getStatus?.(), code: err?.getResponse?.()?.code };
    };

    it('an unknown channel', async () => {
      const { service } = setup(null, undefined);

      expect(
        await refusal(service.uploadCaptions('channel-1', 'video-1', captions))
      ).toEqual({ status: 404, code: 'channel_not_found' });
    });

    it('a platform that takes no caption files', async () => {
      const { service } = setup(channel({ providerIdentifier: 'x' }), {});

      expect(
        await refusal(service.uploadCaptions('channel-1', 'video-1', captions))
      ).toEqual({ status: 400, code: 'captions_not_supported' });
    });

    it('a disabled channel', async () => {
      const { service } = setup(channel({ disabled: true }), {
        uploadCaptions: jest.fn(),
      });

      expect(
        await refusal(service.uploadCaptions('channel-1', 'video-1', captions))
      ).toEqual({ status: 400, code: 'channel_unavailable' });
    });

    it('a token that could not be refreshed', async () => {
      const { service } = setup(
        channel({ tokenExpiration: dayjs().subtract(1, 'minute').toDate() }),
        { uploadCaptions: jest.fn() },
        false
      );

      expect(
        await refusal(service.uploadCaptions('channel-1', 'video-1', captions))
      ).toEqual({ status: 400, code: 'channel_unavailable' });
    });
  });
});

describe('IntegrationService.channelVideos', () => {
  const redis = ioRedis as unknown as { get: jest.Mock; set: jest.Mock };
  const videos = [{ id: '7300000000000000001', title: 'Bölüm 12' }];

  const setup = (
    integration: Record<string, any> | null,
    provider: Record<string, any> | undefined,
    refreshed: false | { accessToken: string } = { accessToken: 'fresh' }
  ) => {
    const repository = {
      getActiveIntegrationById: jest.fn().mockResolvedValue(integration),
    };
    const manager = {
      getSocialIntegration: jest.fn().mockReturnValue(provider),
    };
    const refresh = { refresh: jest.fn().mockResolvedValue(refreshed) };
    const service = new IntegrationService(
      repository as any,
      {} as any,
      manager as any,
      {} as any,
      refresh as any,
      {} as any,
      {} as any
    );
    return { service, repository, refresh };
  };

  const channel = (overrides: Record<string, any> = {}) => ({
    id: 'channel-1',
    internalId: 'open-id',
    providerIdentifier: 'tiktok',
    token: 'stored',
    tokenExpiration: dayjs().add(1, 'hour').toDate(),
    disabled: false,
    refreshNeeded: false,
    inBetweenSteps: false,
    ...overrides,
  });

  const refusal = (promise: Promise<unknown>) =>
    promise.then(
      () => undefined,
      (err: any) => ({
        status: err.getStatus?.(),
        response: err.getResponse?.(),
      })
    );

  beforeEach(() => {
    redis.get.mockReset().mockResolvedValue(null);
    redis.set.mockReset().mockResolvedValue('OK');
  });

  it('lists the videos of a channel of the organization and keeps them an hour', async () => {
    const provider = { channelVideos: jest.fn().mockResolvedValue(videos) };
    const { service, repository } = setup(channel(), provider);

    expect(await service.channelVideos('org-1', 'channel-1', 30)).toEqual(
      videos
    );
    expect(repository.getActiveIntegrationById).toHaveBeenCalledWith(
      'channel-1',
      'org-1'
    );
    expect(provider.channelVideos).toHaveBeenCalledWith(
      'open-id',
      'stored',
      30
    );
    expect(redis.set).toHaveBeenCalledWith(
      'integration:org-1:channel-1:videos:30',
      JSON.stringify(videos),
      'EX',
      3600
    );
  });

  it('answers from the cache within the hour', async () => {
    redis.get.mockResolvedValue(JSON.stringify(videos));
    const provider = { channelVideos: jest.fn() };
    const { service } = setup(channel(), provider);

    expect(await service.channelVideos('org-1', 'channel-1', 30)).toEqual(
      videos
    );
    expect(redis.get).toHaveBeenCalledWith(
      'integration:org-1:channel-1:videos:30'
    );
    expect(provider.channelVideos).not.toHaveBeenCalled();
  });

  it('answers 404 to a channel of another organization', async () => {
    const provider = { channelVideos: jest.fn() };
    const { service } = setup(null, provider);

    expect(
      await refusal(service.channelVideos('org-1', 'channel-b', 30))
    ).toEqual({
      status: 404,
      response: { code: 'channel_not_found', message: 'Channel not found' },
    });
    expect(provider.channelVideos).not.toHaveBeenCalled();
  });

  it('answers 400 to a channel whose platform lists no videos', async () => {
    const { service } = setup(channel({ providerIdentifier: 'x' }), {});

    const refused = await refusal(
      service.channelVideos('org-1', 'channel-1', 30)
    );

    expect(refused?.status).toBe(400);
    expect(refused?.response).toEqual(
      expect.objectContaining({ code: 'unsupported_provider' })
    );
  });

  it('refuses a channel that has to be reconnected', async () => {
    const provider = { channelVideos: jest.fn() };
    const { service } = setup(channel({ refreshNeeded: true }), provider);

    const refused = await refusal(
      service.channelVideos('org-1', 'channel-1', 30)
    );

    expect(refused?.status).toBe(400);
    expect(refused?.response).toEqual(
      expect.objectContaining({ code: 'channel_unavailable' })
    );
    expect(provider.channelVideos).not.toHaveBeenCalled();
  });

  it('refreshes an expired token first', async () => {
    const provider = { channelVideos: jest.fn().mockResolvedValue(videos) };
    const { service, refresh } = setup(
      channel({ tokenExpiration: dayjs().subtract(1, 'hour').toDate() }),
      provider
    );

    await service.channelVideos('org-1', 'channel-1', 7);

    expect(refresh.refresh).toHaveBeenCalledTimes(1);
    expect(refresh.refresh).toHaveBeenCalledWith(expect.anything(), '', true);
    expect(provider.channelVideos).toHaveBeenCalledWith('open-id', 'fresh', 7);
  });

  it('refreshes a token the platform refused and asks once more', async () => {
    const provider = {
      channelVideos: jest
        .fn()
        .mockRejectedValueOnce(
          new RefreshToken(
            'tiktok',
            '{"error":{"code":"access_token_invalid"}}',
            '{}'
          )
        )
        .mockResolvedValueOnce(videos),
    };
    const { service, refresh } = setup(channel(), provider);

    expect(await service.channelVideos('org-1', 'channel-1', 30)).toEqual(
      videos
    );
    expect(refresh.refresh).toHaveBeenCalledTimes(1);
    expect(refresh.refresh).toHaveBeenCalledWith(expect.anything(), '', true);
    expect(provider.channelVideos).toHaveBeenLastCalledWith(
      'open-id',
      'fresh',
      30
    );
  });

  it('answers 429 when the platform still limits the rate', async () => {
    const provider = {
      channelVideos: jest
        .fn()
        .mockRejectedValue(
          new BadBody(
            'tiktok',
            '{"error":{"code":"rate_limit_exceeded"}}',
            '{}',
            'TikTok API rate limit exceeded, please try again later'
          )
        ),
    };
    const { service } = setup(channel(), provider);

    const refused = await refusal(
      service.channelVideos('org-1', 'channel-1', 30)
    );

    expect(refused?.status).toBe(429);
    expect(refused?.response).toEqual(
      expect.objectContaining({ code: 'rate_limited' })
    );
    expect(redis.set).not.toHaveBeenCalled();
  });

  it.each([
    [
      'the token twice',
      new RefreshToken('youtube', '{}', '{}'),
      { code: 'channel_unavailable' },
    ],
    [
      'the request',
      new BadBody(
        'youtube',
        '{"error":{"message":"The quota is used up"}}',
        '{}'
      ),
      { code: 'videos_refused', message: 'The quota is used up' },
    ],
  ])('answers 400 when the platform refuses %s', async (_name, err, answer) => {
    const provider = { channelVideos: jest.fn().mockRejectedValue(err) };
    const { service } = setup(channel(), provider);

    const refused = await refusal(
      service.channelVideos('org-1', 'channel-1', 30)
    );

    expect(refused?.status).toBe(400);
    expect(refused?.response).toMatchObject(answer);
  });
});

describe('IntegrationService.channelProblem', () => {
  const setup = (
    integration: Record<string, any> | null,
    checkChannel?: jest.Mock
  ) => {
    const refresh = { refresh: jest.fn() };
    const service = new IntegrationService(
      {
        getActiveIntegrationById: jest.fn().mockResolvedValue(
          integration && {
            id: 'channel-1',
            providerIdentifier: 'youtube',
            token: 'stored',
            ...integration,
          }
        ),
      } as any,
      {} as any,
      { getSocialIntegration: () => ({ checkChannel }) } as any,
      {} as any,
      refresh as any,
      {} as any,
      {} as any
    );
    return { service, refresh };
  };

  it.each([
    ['is gone', null, 'no longer connected'],
    ['is disabled', { disabled: true }, 'disabled'],
    ['waits for a reconnect', { refreshNeeded: true }, 'reconnected'],
    ['was never finished', { inBetweenSteps: true }, 'reconnected'],
  ])('names a channel that %s without asking', async (_name, row, text) => {
    const check = jest.fn();
    const { service } = setup(row, check);

    expect(await service.channelProblem('org-1', 'channel-1')).toContain(text);
    expect(check).not.toHaveBeenCalled();
  });

  it('names a channel the platform refuses and leaves it as it is', async () => {
    const check = jest.fn().mockRejectedValue(new RefreshToken('', '{}', ''));
    const { service, refresh } = setup({}, check);

    expect(await service.channelProblem('org-1', 'channel-1')).toContain(
      'no longer accepts'
    );
    expect(check).toHaveBeenCalledWith(
      'stored',
      expect.objectContaining({ id: 'channel-1' })
    );
    expect(refresh.refresh).not.toHaveBeenCalled();
  });

  it.each([
    ['the network failed', new TypeError('fetch failed')],
    ['the platform had an error', new BadBody('', '{}', '')],
  ])('says nothing when %s', async (_name, err) => {
    const { service } = setup({}, jest.fn().mockRejectedValue(err));
    expect(await service.channelProblem('org-1', 'channel-1')).toBeUndefined();
  });

  it('says nothing for a platform that cannot be asked', async () => {
    const { service } = setup({});
    expect(await service.channelProblem('org-1', 'channel-1')).toBeUndefined();
  });
});

describe('IntegrationService comments and languages', () => {
  const redis = ioRedis as unknown as {
    get: jest.Mock;
    set: jest.Mock;
    del: jest.Mock;
  };

  const channel = (id: string, overrides: Record<string, any> = {}) => ({
    id,
    name: `Name ${id}`,
    customName: null as string | null,
    picture: `https://cdn/${id}.jpg`,
    internalId: `platform-${id}`,
    providerIdentifier: 'full',
    token: 'stored',
    tokenExpiration: dayjs().add(1, 'hour').toDate(),
    disabled: false,
    refreshNeeded: false,
    inBetweenSteps: false,
    ...overrides,
  });

  const comment = (id: string, minute: number, replies: boolean[] = []) => ({
    id,
    text: `Text ${id}`,
    author: '@ada',
    createdAt: `2026-12-20T10:0${minute}:00.000Z`,
    own: false,
    url: null as string | null,
    canReply: true,
    post: { title: 'Episode 4', url: null as string | null },
    replies: replies.map((own, index) => ({
      id: `${id}.${index}`,
      text: 'Reply',
      author: '@x',
      createdAt: '2026-12-20T11:00:00.000Z',
      own,
    })),
  });

  const setup = (
    channels: ReturnType<typeof channel>[],
    provider: Record<string, any>,
    refreshed: false | { accessToken: string } = { accessToken: 'fresh' }
  ) => {
    const refresh = { refresh: jest.fn().mockResolvedValue(refreshed) };
    const service = new IntegrationService(
      {
        getActiveIntegrationById: jest.fn(async (id: string, org: string) =>
          org === 'org-1' ? channels.find((p) => p.id === id) || null : null
        ),
        getIntegrationsList: jest.fn(async () => channels),
      } as any,
      {} as any,
      {
        getSocialIntegration: (identifier: string) =>
          identifier === 'full' ? provider : {},
      } as any,
      {} as any,
      refresh as any,
      {} as any,
      {} as any
    );
    return { service, refresh };
  };

  const code = (promise: Promise<unknown>) =>
    promise.then(
      () => undefined,
      (err: any) => err.getResponse?.()
    );

  beforeEach(() => {
    redis.get.mockReset().mockResolvedValue(null);
    redis.set.mockReset().mockResolvedValue('OK');
    redis.del.mockReset().mockResolvedValue(1);
  });

  it('puts the comments of all channels in one list, newest first', async () => {
    const channelComments = jest
      .fn()
      .mockResolvedValueOnce([comment('a', 1), comment('b', 5, [false, true])])
      .mockResolvedValueOnce([comment('c', 3, [true, false])]);
    const { service } = setup(
      [
        channel('1'),
        channel('2', { customName: 'Mine' }),
        channel('3', { providerIdentifier: 'none' }),
        channel('4', { disabled: true }),
      ],
      { channelComments, replyMaxLength: 2200 }
    );

    const { comments, channels } = await service.comments('org-1');

    expect(comments.map(({ id, answered }) => [id, answered])).toEqual([
      ['b', true],
      // somebody wrote again after the channel
      ['c', false],
      ['a', false],
    ]);
    expect(comments[1].channel).toBe('2');
    expect(channels).toEqual([
      {
        id: '1',
        name: 'Name 1',
        picture: 'https://cdn/1.jpg',
        identifier: 'full',
        replyMaxLength: 2200,
      },
      {
        id: '2',
        name: 'Mine',
        picture: 'https://cdn/2.jpg',
        identifier: 'full',
        replyMaxLength: 2200,
      },
    ]);
    expect(channelComments).toHaveBeenCalledWith(
      'platform-1',
      'stored',
      expect.objectContaining({ id: '1' })
    );
    expect(redis.set).toHaveBeenCalledWith(
      'integration:org-1:1:comments',
      expect.any(String),
      'EX',
      300
    );
  });

  it('shows the other channels when one can not be read', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation();
    const channelComments = jest.fn(async (id: string) => {
      if (id === 'platform-1') {
        throw new BadBody(
          'full',
          '{"error":{"message":"(#10) No permission"}}',
          '{}',
          'Unknown Error'
        );
      }
      if (id === 'platform-2') {
        throw new TypeError('fetch failed');
      }
      return [comment('a', 1)];
    });
    const { service } = setup(
      [
        channel('1'),
        channel('2'),
        channel('3'),
        channel('4', { refreshNeeded: true }),
      ],
      { channelComments }
    );

    const { comments, channels } = await service.comments('org-1');

    expect(comments).toHaveLength(1);
    expect(channels.map(({ id, error }: any) => [id, error])).toEqual([
      ['1', { code: 'comments_refused', message: '(#10) No permission' }],
      ['2', { code: 'comments_failed' }],
      ['3', undefined],
      ['4', expect.objectContaining({ code: 'channel_unavailable' })],
    ]);
    error.mockRestore();
  });

  it('does not wait for a channel that is too slow', async () => {
    jest.useFakeTimers();
    const error = jest.spyOn(console, 'error').mockImplementation();
    const { service } = setup([channel('1'), channel('2')], {
      channelComments: jest.fn(async (id: string) =>
        id === 'platform-1' ? new Promise(() => undefined) : [comment('a', 1)]
      ),
    });

    const list = service.comments('org-1');
    // the proxy in front of the server gives up after a minute
    await jest.advanceTimersByTimeAsync(45000);
    const { comments, channels } = await list;
    jest.useRealTimers();

    expect(comments).toHaveLength(1);
    expect(channels[0].error).toEqual({ code: 'comments_failed' });
    error.mockRestore();
  });

  it('answers a comment and keeps the answer in the list', async () => {
    const replyToComment = jest.fn().mockResolvedValue({ id: 'new' });
    const { service } = setup([channel('1')], { replyToComment });
    redis.get.mockImplementation(async (key: string) =>
      key === 'integration:org-1:1:comments'
        ? JSON.stringify([comment('a', 1)])
        : null
    );

    const reply = await service.replyToComment('org-1', '1', 'a', 'Thanks!');

    expect(reply).toMatchObject({ id: 'new', text: 'Thanks!', own: true });
    expect(replyToComment).toHaveBeenCalledWith('stored', 'a', 'Thanks!');
    // the platform can be late with it, and nobody should answer twice
    expect(redis.set).toHaveBeenCalledWith(
      'integration:org-1:1:replied:a',
      'new',
      'EX',
      86400
    );
    const [key, saved, ...keep] = redis.set.mock.calls[2];
    // a list that ran out in the meantime does not come back without an end
    expect([key, ...keep]).toEqual([
      'integration:org-1:1:comments',
      'KEEPTTL',
      'XX',
    ]);
    expect(JSON.parse(saved)[0].replies).toEqual([
      expect.objectContaining({ id: 'new', own: true }),
    ]);
  });

  it('answers a comment somebody else answered only after it was seen', async () => {
    const replyToComment = jest.fn().mockResolvedValue({ id: 'second' });
    const { service } = setup([channel('1')], { replyToComment });
    redis.get.mockImplementation(async (key: string) =>
      key === 'integration:org-1:1:replied:a' ? 'first' : null
    );

    // with its id the person can answer again, also when it is deleted by now
    expect(
      await code(service.replyToComment('org-1', '1', 'a', 'Thanks!', ['old']))
    ).toMatchObject({ code: 'already_answered', replyId: 'first' });
    expect(replyToComment).not.toHaveBeenCalled();

    await service.replyToComment('org-1', '1', 'a', 'Thanks!', ['first']);
    expect(replyToComment).toHaveBeenCalledTimes(1);
  });

  it('sends one of two answers written at the same time', async () => {
    const replyToComment = jest.fn().mockResolvedValue({ id: 'new' });
    const { service } = setup([channel('1')], { replyToComment });
    redis.set.mockResolvedValueOnce('OK').mockResolvedValueOnce(null);

    const second = await Promise.allSettled([
      service.replyToComment('org-1', '1', 'a', 'Thanks!'),
      service.replyToComment('org-1', '1', 'a', 'Thank you!'),
    ]);

    expect(second.map(({ status }) => status)).toEqual([
      'fulfilled',
      'rejected',
    ]);
    expect(replyToComment).toHaveBeenCalledTimes(1);
    expect(redis.del).toHaveBeenCalledTimes(1);
  });

  it('says when nobody knows whether the answer is there', async () => {
    const replyToComment = jest
      .fn()
      .mockRejectedValue(new UnknownOutcome('full', '{}'));
    const { service } = setup([channel('1')], { replyToComment });

    const { replyId, ...rest } = await code(
      service.replyToComment('org-1', '1', 'a', 'Thanks!')
    );
    expect(rest).toMatchObject({ code: 'reply_unknown' });
    expect(replyToComment).toHaveBeenCalledTimes(1);
    // only who was told can send again without a warning
    expect(redis.set).toHaveBeenCalledWith(
      'integration:org-1:1:replied:a',
      replyId,
      'EX',
      86400
    );
    // the next look at the list shows it
    expect(redis.del).toHaveBeenCalledWith('integration:org-1:1:comments');
  });

  it('does not say that an answer failed when only the list could not be kept', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation();
    const { service } = setup([channel('1')], {
      replyToComment: jest.fn().mockResolvedValue({ id: 'new' }),
    });
    redis.set.mockResolvedValueOnce('OK').mockRejectedValue(new Error('redis'));

    expect(
      await service.replyToComment('org-1', '1', 'a', 'Thanks!')
    ).toMatchObject({ id: 'new' });
    error.mockRestore();
  });

  it('answers with a new token when the platform refused the stored one', async () => {
    const replyToComment = jest
      .fn()
      .mockRejectedValueOnce(new RefreshToken('full', '{}', '{}'))
      .mockResolvedValue({ id: 'new' });
    const { service } = setup([channel('1')], { replyToComment });

    await service.replyToComment('org-1', '1', 'a', 'Thanks!');
    expect(replyToComment.mock.calls.map(([token]) => token)).toEqual([
      'stored',
      'fresh',
    ]);
  });

  it('says why an answer was refused', async () => {
    const { service } = setup([channel('1')], {
      replyToComment: jest
        .fn()
        .mockRejectedValue(
          new BadBody('full', '{"error":{"message":"Comments are off"}}', '{}')
        ),
    });
    expect(
      await code(service.replyToComment('org-1', '1', 'a', 'Thanks!'))
    ).toEqual({ code: 'reply_refused', message: 'Comments are off' });
    expect(
      await code(service.replyToComment('org-2', '1', 'a', 'Thanks!'))
    ).toMatchObject({ code: 'channel_not_found' });
  });

  it('reads and adds the languages of a video', async () => {
    const texts = { title: 'Bölüm 4', description: '', language: 'tr' };
    const provider = {
      videoTexts: jest.fn().mockResolvedValue(texts),
      videoCaptions: jest.fn().mockResolvedValue('srt'),
      addVideoLanguage: jest.fn().mockResolvedValue(undefined),
    };
    const { service } = setup(
      [channel('1'), channel('2', { providerIdentifier: 'none' })],
      provider
    );
    const english = { language: 'en', title: 'Episode 4', description: '' };

    expect(await service.videoTexts('org-1', '1', 'v1')).toEqual(texts);
    expect(await service.videoCaptions('org-1', '1', 'v1', 'tr')).toBe('srt');
    await service.addVideoLanguage('org-1', '1', 'v1', 'tr', english);
    expect(provider.addVideoLanguage).toHaveBeenCalledWith(
      'stored',
      'v1',
      'tr',
      english
    );
    expect(await code(service.videoTexts('org-1', '2', 'v1'))).toMatchObject({
      code: 'languages_not_supported',
    });
  });
});
