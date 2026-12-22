import dayjs from 'dayjs';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import {
  BadBody,
  RefreshToken,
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
  ioRedis: { get: jest.fn(), set: jest.fn() },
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
