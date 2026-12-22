import { RefreshIntegrationService } from '@gitroom/nestjs-libraries/integrations/refresh.integration.service';

jest.mock('@gitroom/nestjs-libraries/integrations/integration.manager', () => ({
  IntegrationManager: class {},
}));
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service',
  () => ({ IntegrationService: class {} })
);
jest.mock('@gitroom/helpers/utils/timer', () => ({
  timer: () => Promise.resolve(),
}));

describe('RefreshIntegrationService', () => {
  const refresh = async (quiet?: boolean) => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const channels = {
      getIntegrationById: jest.fn().mockResolvedValue(null),
      refreshNeeded: jest.fn().mockResolvedValue(true),
      informAboutRefreshError: jest.fn(),
    };
    const service = new RefreshIntegrationService(
      {
        getSocialIntegration: () => ({
          refreshToken: jest.fn().mockRejectedValue(new Error('fetch failed')),
        }),
      } as any,
      channels as any,
      {} as any
    );
    const result = await service.refresh(
      { id: 'channel-1', organizationId: 'org-1' } as any,
      '',
      quiet
    );
    return { result, channels };
  };

  afterEach(() => jest.restoreAllMocks());

  it('marks the channel and tells the user when a refresh fails', async () => {
    const { result, channels } = await refresh();

    expect(result).toBe(false);
    expect(channels.refreshNeeded).toHaveBeenCalledTimes(1);
    expect(channels.informAboutRefreshError).toHaveBeenCalledTimes(1);
  });

  it('leaves the channel as it is when nobody waits for the answer', async () => {
    const { result, channels } = await refresh(true);

    expect(result).toBe(false);
    expect(channels.refreshNeeded).not.toHaveBeenCalled();
    expect(channels.informAboutRefreshError).not.toHaveBeenCalled();
  });
});
