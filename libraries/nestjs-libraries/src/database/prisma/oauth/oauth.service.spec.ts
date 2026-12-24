import { AuthService } from '@gitroom/helpers/auth/auth.service';
import { OAuthService } from '@gitroom/nestjs-libraries/database/prisma/oauth/oauth.service';

jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/media/media.service',
  () => ({
    MediaService: class {},
  })
);
jest.mock('@gitroom/nestjs-libraries/integrations/integration.manager', () => ({
  IntegrationManager: class {},
}));

describe('OAuthService, a connection limited to a single platform', () => {
  const setup = (platform: string | null = null) => {
    const repository = {
      findByAccessToken: jest.fn(async (token: string) =>
        token === AuthService.fixedEncryption('pos_token')
          ? {
              platform,
              organizationId: 'org-1',
              organization: { id: 'org-1' },
              user: {
                organizations: [{ organizationId: 'org-1', role: 'USER' }],
              },
            }
          : null
      ),
      createAuthorization: jest.fn(),
    };
    return {
      repository,
      service: new OAuthService(
        repository as any,
        {} as any,
        {
          getPlatforms: () => [
            {
              identifier: 'linkedin',
              name: 'LinkedIn',
              providers: ['linkedin', 'linkedin-page'],
            },
          ],
        } as any
      ),
    };
  };

  beforeAll(() => {
    process.env.JWT_SECRET = 'test';
  });

  it('opens nothing but the endpoints of its platform', async () => {
    const { service } = setup('linkedin');

    expect(await service.getOrgByOAuthToken('pos_token')).toBeNull();
    expect(await service.getOrgByOAuthToken('pos_token', 'x')).toBeNull();
    expect(
      await service.getOrgByOAuthToken('pos_token', 'linkedin')
    ).toMatchObject({ organization: { id: 'org-1' }, role: 'USER' });
  });

  it('leaves a connection without a platform as it was', async () => {
    const { service } = setup();

    for (const platform of [undefined, 'linkedin']) {
      expect(
        await service.getOrgByOAuthToken('pos_token', platform)
      ).toMatchObject({ organization: { id: 'org-1' }, role: 'USER' });
    }
    expect(await service.getOrgByOAuthToken('pos_other')).toBeNull();
  });

  it('reads the platform from the address of the endpoint', () => {
    const { service } = setup();

    for (const path of [
      'mcp-oauth-dynamic-linkedin',
      'mcp-oauth-claude-linkedin/',
      'mcp-oauth-claude-LinkedIn',
      'api/mcp-oauth-dynamic-linkedin',
    ]) {
      expect(
        service.resourcePlatform(`https://app.test/${path}`)?.identifier
      ).toBe('linkedin');
    }
    for (const resource of [
      undefined,
      'no address',
      'https://app.test/mcp-oauth-dynamic',
      'https://app.test/mcp-oauth-claude',
      'https://app.test/api/mcp-oauth-dynamic',
    ]) {
      expect(service.resourcePlatform(resource)).toBeUndefined();
    }
  });

  it('refuses a platform it does not know instead of giving everything', () => {
    const { service } = setup();

    for (const path of ['mcp-oauth-dynamic-unknown', 'mcp-oauth-claude-']) {
      expect(() =>
        service.resourcePlatform(`https://app.test/${path}`)
      ).toThrow('Invalid resource');
    }
  });

  it('saves the platform with the connection', async () => {
    const { service, repository } = setup();

    await service.createAuthorizationCode('a', 'u', 'org-1', {}, 'linkedin');

    expect(repository.createAuthorization).toHaveBeenCalledWith(
      expect.objectContaining({ platform: 'linkedin' })
    );
  });
});
