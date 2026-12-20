import dayjs from 'dayjs';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';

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
