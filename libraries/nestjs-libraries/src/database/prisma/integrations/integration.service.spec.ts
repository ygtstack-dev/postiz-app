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

describe('IntegrationService.viewerCountries', () => {
  const redis = ioRedis as unknown as { get: jest.Mock; set: jest.Mock };
  const row = (country: string, views: number) => ({
    country,
    views,
    minutesWatched: views * 2,
    averageWatched: 0.4,
  });

  const setup = (
    provider: Record<string, any>,
    integration: Record<string, any> | null = {}
  ) => {
    const repository = {
      getActiveIntegrationById: jest.fn().mockResolvedValue(
        integration && {
          id: 'channel-1',
          internalId: 'UC1',
          providerIdentifier: 'youtube',
          token: 'stored',
          tokenExpiration: dayjs().add(1, 'hour').toDate(),
          disabled: false,
          refreshNeeded: false,
          inBetweenSteps: false,
          ...integration,
        }
      ),
    };
    const refresh = {
      refresh: jest.fn().mockResolvedValue({ accessToken: 'fresh' }),
    };
    const service = new IntegrationService(
      repository as any,
      {} as any,
      { getSocialIntegration: jest.fn().mockReturnValue(provider) } as any,
      {} as any,
      refresh as any,
      {} as any,
      {} as any
    );
    return { service, repository, refresh };
  };

  beforeEach(() => {
    redis.get.mockReset().mockResolvedValue(null);
    redis.set.mockReset().mockResolvedValue('OK');
  });

  it('tells where the viewers of the last 90 days were, kept for 12 hours', async () => {
    const rows = [row('TR', 600), row('DE', 300), row('AT', 100)];
    const viewerCountries = jest.fn().mockResolvedValue(rows);
    const { service, repository } = setup({
      viewerCountries,
      captionsLanguage: 'tr',
    });

    expect(await service.viewerCountries('org-1', 'channel-1')).toEqual({
      days: 90,
      countries: [
        { ...rows[0], share: 0.6 },
        { ...rows[1], share: 0.3 },
        { ...rows[2], share: 0.1 },
      ],
      languages: [
        { language: 'tr', countries: ['TR'], share: 0.6, own: true },
        { language: 'de', countries: ['DE', 'AT'], share: 0.4, own: false },
      ],
    });
    expect(repository.getActiveIntegrationById).toHaveBeenCalledWith(
      'channel-1',
      'org-1'
    );
    expect(viewerCountries).toHaveBeenCalledWith('UC1', 'stored', 90);
    expect(redis.set).toHaveBeenCalledWith(
      'integration:org-1:channel-1:countries:90',
      JSON.stringify(rows),
      'EX',
      12 * 60 * 60
    );
  });

  it('answers from what was kept', async () => {
    redis.get.mockResolvedValue(JSON.stringify([row('TR', 5)]));
    const viewerCountries = jest.fn();
    const { service } = setup({ viewerCountries });

    expect(await service.viewerCountries('org-1', 'channel-1')).toMatchObject({
      countries: [{ country: 'TR', share: 1 }],
    });
    expect(viewerCountries).not.toHaveBeenCalled();
  });

  it('puts the languages of the most views first, the own one whatever its share', async () => {
    const { service } = setup({
      viewerCountries: jest.fn().mockResolvedValue([
        row('US', 500),
        row('DE', 480),
        row('GB', 9),
        // less than one percent is worth no translation
        row('FR', 6),
        row('TR', 5),
      ]),
      // the platforms write their languages in different ways
      captionsLanguage: 'tr_TR',
    });

    const { languages } = await service.viewerCountries('org-1', 'channel-1');

    expect(languages.map(({ language, own }) => [language, own])).toEqual([
      ['en', false],
      ['de', false],
      ['tr', true],
    ]);
  });

  it('has no share of nothing', async () => {
    const { service } = setup({
      viewerCountries: jest.fn().mockResolvedValue([row('TR', 0)]),
    });

    expect(await service.viewerCountries('org-1', 'channel-1')).toEqual({
      days: 90,
      countries: [],
      languages: [],
    });
  });

  it('refreshes a token the platform refused and asks once more', async () => {
    const viewerCountries = jest
      .fn()
      .mockRejectedValueOnce(new RefreshToken('youtube', '{}', '{}'))
      .mockResolvedValueOnce([row('TR', 1)]);
    const { service, refresh } = setup({ viewerCountries });

    await service.viewerCountries('org-1', 'channel-1');

    expect(refresh.refresh).toHaveBeenCalledTimes(1);
    expect(viewerCountries).toHaveBeenLastCalledWith('UC1', 'fresh', 90);
  });

  it('tells what led the viewers to the videos and what they searched for', async () => {
    const searches = [{ text: 'masal dinle', views: 25 }];
    const viewerSources = jest.fn().mockResolvedValue([
      { label: 'Shorts feed', views: 75, minutesWatched: 20 },
      { label: 'YouTube search', views: 25, minutesWatched: 30 },
      { label: 'Playlists', views: 0, minutesWatched: 0 },
    ]);
    const viewerSearches = jest.fn().mockResolvedValue(searches);
    const { service } = setup({ viewerSources, viewerSearches });

    expect(await service.viewerSources('org-1', 'channel-1')).toEqual({
      days: 90,
      sources: [
        { label: 'Shorts feed', views: 75, minutesWatched: 20, share: 0.75 },
        { label: 'YouTube search', views: 25, minutesWatched: 30, share: 0.25 },
      ],
      searches,
    });
    expect(viewerSources).toHaveBeenCalledWith('UC1', 'stored', 90);
    expect(viewerSearches).toHaveBeenCalledWith('UC1', 'stored', 90);
    expect(redis.set.mock.calls.map(([key]) => key)).toEqual([
      'integration:org-1:channel-1:sources:90',
      'integration:org-1:channel-1:searches:90',
    ]);
  });

  it('tells the sources without the words the platform refused, and asks again', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation();
    const searches = [{ text: 'masal dinle', views: 4 }];
    const { service } = setup({
      viewerSources: jest
        .fn()
        .mockResolvedValue([
          { label: 'Shorts feed', views: 4, minutesWatched: 1 },
        ]),
      viewerSearches: jest
        .fn()
        .mockRejectedValueOnce(new BadBody('youtube', '{}', '{}', 'No'))
        .mockResolvedValueOnce(searches),
    });

    expect(await service.viewerSources('org-1', 'channel-1')).toMatchObject({
      sources: [{ share: 1 }],
      searches: null,
    });
    expect(redis.set).toHaveBeenCalledTimes(1);
    expect(await service.viewerSources('org-1', 'channel-1')).toMatchObject({
      searches,
    });
    error.mockRestore();
  });

  it('has no words for a platform that does not tell them', async () => {
    const { service } = setup({
      viewerSources: jest.fn().mockResolvedValue([]),
    });

    expect(await service.viewerSources('org-1', 'channel-1')).toEqual({
      days: 90,
      sources: [],
      searches: [],
    });
  });

  it.each([
    ['a channel of another organization', null, {}, 404, 'channel_not_found'],
    ['a platform that can not tell', {}, {}, 400, 'unsupported_provider'],
    [
      'a refused request',
      {},
      {
        viewerCountries: jest
          .fn()
          .mockRejectedValue(new BadBody('youtube', '{}', '{}', 'No')),
      },
      400,
      'countries_refused',
    ],
  ])(
    'says why there is nothing for %s',
    async (_n, channel, provider, status, code) => {
      const { service } = setup(provider, channel);

      const err: any = await service
        .viewerCountries('org-1', 'channel-1')
        .catch((e) => e);

      expect(err.getStatus()).toBe(status);
      expect(err.getResponse()).toMatchObject({ code });
      expect(redis.set).not.toHaveBeenCalled();
    }
  );
});

describe('IntegrationService.updateProviderSettings', () => {
  const item = (title: string, type: string, value: any) => ({
    title,
    description: '',
    type,
    value,
  });

  const setup = (stored: string | null) => {
    const repository = {
      getIntegrationById: jest
        .fn()
        .mockResolvedValue({ additionalSettings: stored }),
      updateProviderSettings: jest.fn(),
    };
    const service = new IntegrationService(
      repository as any,
      ...(Array(6).fill({}) as [any])
    );
    return { service, repository };
  };

  it('keeps the hidden settings as they are stored', async () => {
    const { service, repository } = setup(
      JSON.stringify([
        item('Verified', 'checkbox', false),
        item('Time', 'hidden', '22:30'),
      ])
    );

    // a window that was open while the time was changed, and one that makes
    // up a hidden setting
    await service.updateProviderSettings(
      'org-1',
      'channel-1',
      JSON.stringify([
        item('Verified', 'checkbox', true),
        item('Time', 'hidden', '09:00'),
        item('Other', 'hidden', true),
      ])
    );

    expect(repository.getIntegrationById).toHaveBeenCalledWith(
      'org-1',
      'channel-1'
    );
    const [org, id, saved] = repository.updateProviderSettings.mock.calls[0];
    expect([org, id]).toEqual(['org-1', 'channel-1']);
    expect(JSON.parse(saved)).toEqual([
      item('Verified', 'checkbox', true),
      item('Time', 'hidden', '22:30'),
    ]);
  });

  it('saves the settings of a channel without stored ones', async () => {
    const { service, repository } = setup(null);
    const settings = JSON.stringify([item('Verified', 'checkbox', true)]);
    await service.updateProviderSettings('org-1', 'channel-1', settings);
    expect(repository.updateProviderSettings).toHaveBeenCalledWith(
      'org-1',
      'channel-1',
      settings
    );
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
        canHide: false,
      },
      {
        id: '2',
        name: 'Mine',
        picture: 'https://cdn/2.jpg',
        identifier: 'full',
        replyMaxLength: 2200,
        canHide: false,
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

  it('reads only the channel that is asked for', async () => {
    const channelComments = jest.fn().mockResolvedValue([comment('a', 1)]);
    const { service } = setup(
      [channel('1'), channel('2'), channel('3', { disabled: true })],
      { channelComments }
    );

    const { comments, channels } = await service.comments('org-1', '2');

    expect(channels.map(({ id }) => id)).toEqual(['2']);
    expect(comments.map((p) => p.channel)).toEqual(['2']);
    expect(channelComments).toHaveBeenCalledTimes(1);

    for (const id of ['3', 'of-somebody-else']) {
      expect(await code(service.comments('org-1', id))).toMatchObject({
        code: 'channel_not_found',
      });
    }
    expect(channelComments).toHaveBeenCalledTimes(1);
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

  it('waits as long as the caller wants and fails the way they say', async () => {
    jest.useFakeTimers();
    const { service } = setup([]);
    const late = new Error('late');
    const failed = jest.fn();
    service.inTime(new Promise(() => undefined), 15, late).catch(failed);

    await jest.advanceTimersByTimeAsync(14_000);
    expect(failed).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1_000);
    expect(failed).toHaveBeenCalledWith(late);
    jest.useRealTimers();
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

  it.each([
    ['a comment', 'a', (list: any[]) => list[0]],
    ['a reply', 'a.1', (list: any[]) => list[0].replies[1]],
  ])('hides %s and shows it again', async (_name, id, find) => {
    const hideComment = jest.fn().mockResolvedValue(undefined);
    const { service } = setup([channel('1')], { hideComment });
    redis.get.mockResolvedValue(
      JSON.stringify([comment('a', 1, [true, false]), comment('b', 2)])
    );

    for (const hidden of [true, false]) {
      redis.set.mockClear();
      expect(await service.hideComment('org-1', '1', id, hidden)).toEqual({
        hidden,
      });
      expect(hideComment).toHaveBeenLastCalledWith('stored', id, hidden);

      const [key, saved, ...keep] = redis.set.mock.calls[0];
      expect([key, ...keep]).toEqual([
        'integration:org-1:1:comments',
        'KEEPTTL',
        'XX',
      ]);
      expect(find(JSON.parse(saved)).hidden).toBe(hidden);
      expect(saved.match(/"hidden"/g)).toHaveLength(1);
    }
  });

  it('does not count a hidden reply as the last word', async () => {
    const spam = comment('a', 1, [true, false]);
    (spam.replies[1] as any).hidden = true;
    const { service } = setup([channel('1')], {
      channelComments: jest.fn().mockResolvedValue([spam]),
      hideComment: jest.fn(),
    });

    const { comments, channels } = await service.comments('org-1');

    expect(comments[0].answered).toBe(true);
    expect(channels[0].canHide).toBe(true);
  });

  it('says why a comment was not hidden and leaves the list as it is', async () => {
    const { service } = setup([channel('1')], {
      hideComment: jest
        .fn()
        .mockRejectedValue(
          new BadBody('full', '{"error":{"message":"Not yours"}}', '{}')
        ),
    });
    expect(await code(service.hideComment('org-1', '1', 'a', true))).toEqual({
      code: 'hide_refused',
      message: 'Not yours',
    });
    expect(
      await code(service.hideComment('org-2', '1', 'a', true))
    ).toMatchObject({ code: 'channel_not_found' });
    expect(redis.set).not.toHaveBeenCalled();

    const { service: without } = setup([channel('1')], {});
    expect(
      await code(without.hideComment('org-1', '1', 'a', true))
    ).toMatchObject({ code: 'unsupported_provider' });
  });

  it('reads the comments again when nobody knows whether one was hidden', async () => {
    const { service } = setup([channel('1')], {
      hideComment: jest
        .fn()
        .mockRejectedValue(new UnknownOutcome('full', '{}')),
    });

    expect(
      await code(service.hideComment('org-1', '1', 'a', true))
    ).toMatchObject({ code: 'hide_unknown' });
    expect(redis.del).toHaveBeenCalledWith('integration:org-1:1:comments');
    expect(redis.set).not.toHaveBeenCalled();
  });

  it('changes the cover of a video, with a new token after a refusal', async () => {
    const changeVideoCover = jest
      .fn()
      .mockRejectedValueOnce(new RefreshToken('full', '{}', '{}'))
      .mockResolvedValue(undefined);
    const { service } = setup([channel('1')], { changeVideoCover });

    expect(
      await service.changeVideoCover('org-1', '1', 'video-1', 'cover.jpg')
    ).toEqual({ changed: true });
    expect(changeVideoCover.mock.calls).toEqual([
      ['stored', 'video-1', 'cover.jpg'],
      ['fresh', 'video-1', 'cover.jpg'],
    ]);
  });

  it('asks no platform about a video of a channel that is not theirs', async () => {
    const changeVideoCover = jest.fn();
    const { service } = setup([channel('1')], { changeVideoCover });
    expect(
      await code(service.changeVideoCover('org-2', '1', 'v', 'cover.jpg'))
    ).toMatchObject({ code: 'channel_not_found' });
    expect(changeVideoCover).not.toHaveBeenCalled();

    const { service: without } = setup([channel('1')], {});
    expect(
      await code(without.changeVideoCover('org-1', '1', 'v', 'cover.jpg'))
    ).toMatchObject({ code: 'unsupported_provider' });
  });

  it('gives the reason of the platform when it refused a cover', async () => {
    const message =
      'The user has uploaded too many thumbnails recently. Please try the request again later.';
    const { service } = setup([channel('1')], {
      changeVideoCover: jest.fn().mockRejectedValue(
        new BadBody(
          'full',
          JSON.stringify({
            error: {
              code: 429,
              message,
              errors: [
                {
                  message,
                  domain: 'youtube.thumbnail',
                  reason: 'uploadRateLimitExceeded',
                },
              ],
            },
          }),
          '{}'
        )
      ),
    });

    expect(
      await code(service.changeVideoCover('org-1', '1', 'v', 'cover.jpg'))
    ).toEqual({ code: 'cover_refused', message });
  });

  it('says that a cover can be sent again after an unclear answer', async () => {
    const { service } = setup([channel('1')], {
      changeVideoCover: jest
        .fn()
        .mockRejectedValue(new UnknownOutcome('full', '{}')),
    });

    const refused = await service
      .changeVideoCover('org-1', '1', 'v', 'cover.jpg')
      .catch((e) => e);
    expect(refused.getStatus()).toBe(503);
    expect(refused.getResponse()).toMatchObject({ code: 'cover_unknown' });
  });

  it('does not take a failure of its own for an unclear answer', async () => {
    const failure = new Error('the database is gone');
    const { service } = setup([channel('1')], {
      changeVideoCover: jest.fn().mockRejectedValue(failure),
    });

    await expect(
      service.changeVideoCover('org-1', '1', 'v', 'cover.jpg')
    ).rejects.toBe(failure);
  });

  it('sends a notification with the stored token, and a new one after a refusal', async () => {
    const sendNotification = jest
      .fn()
      .mockRejectedValueOnce(new RefreshToken('full', '{}', '{}'))
      .mockResolvedValue(undefined);
    const { service } = setup([channel('1')], { sendNotification });

    await service.sendNotification('org-1', '1', 'Merhaba');

    expect(sendNotification.mock.calls).toEqual([
      ['stored', 'Merhaba'],
      ['fresh', 'Merhaba'],
    ]);
  });

  it('does not send a notification again when nobody knows whether it is there', async () => {
    const sendNotification = jest
      .fn()
      .mockRejectedValue(new UnknownOutcome('full', '{}'));
    const { service } = setup([channel('1')], { sendNotification });

    await expect(
      service.sendNotification('org-1', '1', 'Merhaba')
    ).rejects.toBeInstanceOf(UnknownOutcome);
    expect(sendNotification).toHaveBeenCalledTimes(1);
  });

  it.each([
    [429, 'rate_limited', 'Too Many Requests: retry after 3'],
    [400, 'notification_refused', 'Bad Request: chat not found'],
  ])(
    'answers a refused notification with %s %s',
    async (status, refused, description) => {
      const { service } = setup([channel('1')], {
        sendNotification: jest
          .fn()
          .mockRejectedValue(
            new BadBody(
              'full',
              JSON.stringify({ status, error_code: status, description }),
              '{}',
              description
            )
          ),
      });

      await expect(
        service.sendNotification('org-1', '1', 'Merhaba')
      ).rejects.toMatchObject({ status, response: { code: refused } });
    }
  );

  it('refuses a notification to a channel that can not take it', async () => {
    const sendNotification = jest.fn();
    const { service } = setup(
      [
        channel('1'),
        channel('2', { providerIdentifier: 'none' }),
        channel('3', { disabled: true }),
      ],
      { sendNotification }
    );
    const send = (org: string, id: string) =>
      code(service.sendNotification(org, id, 'Merhaba'));

    expect(await send('org-2', '1')).toMatchObject({
      code: 'channel_not_found',
    });
    expect(await send('org-1', '2')).toMatchObject({
      code: 'unsupported_provider',
    });
    expect(await send('org-1', '3')).toMatchObject({
      code: 'channel_unavailable',
    });
    expect(sendNotification).not.toHaveBeenCalled();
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

describe('IntegrationService.processInternalPlug', () => {
  const run = async (published: string, plugName: string) => {
    const repostPostUsers = jest.fn();
    const service = new IntegrationService(
      {
        getIntegrationById: jest.fn(async (_org: string, id: string) => ({
          id,
          providerIdentifier: id === 'published' ? published : 'linkedin',
        })),
      } as any,
      {} as any,
      {
        getInternalPlugs: (provider: string) => ({
          internalPlugs: provider.startsWith('linkedin')
            ? [{ identifier: 'repost', methodName: 'repostPostUsers' }]
            : [],
        }),
        getSocialIntegration: () => ({ repostPostUsers }),
      } as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any
    );
    await service.processInternalPlug({
      post: 'post-1',
      originalIntegration: 'published',
      integration: 'other',
      plugName,
      orgId: 'org-1',
      delay: 0,
      information: {},
    });
    return repostPostUsers.mock.calls.length;
  };

  it('runs only a plug of the platform the post is on', async () => {
    expect(await run('linkedin-page', 'repost')).toBe(1);
    expect(await run('youtube', 'repost')).toBe(0);
    expect(await run('linkedin-page', 'unknown')).toBe(0);
  });
});
