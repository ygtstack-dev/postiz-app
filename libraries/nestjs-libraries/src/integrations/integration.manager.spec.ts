import { IntegrationManager } from '@gitroom/nestjs-libraries/integrations/integration.manager';

// jest does not load a package that is only ES modules
jest.mock('nostr-tools', () => ({ SimplePool: class {} }));

describe('IntegrationManager.getPlatformTools', () => {
  const manager = new IntegrationManager();

  it('gives every provider method as a tool with a name and a title', () => {
    const tools = manager.getAllTools();
    for (const platform of manager.getPlatforms()) {
      const names = manager
        .getPlatformTools(platform)
        .map(({ name, title, methodName }) => {
          expect(title).toBeTruthy();
          expect(name).toMatch(/^[a-zA-Z]+$/);
          return methodName;
        });
      expect(new Set(names)).toEqual(
        new Set(
          platform.providers.flatMap((p) => tools[p].map((t) => t.methodName))
        )
      );
    }
  });

  it('lists the playlists of a YouTube channel', () => {
    const youtube = manager
      .getPlatforms()
      .find((p) => p.identifier === 'youtube')!;
    expect(manager.getPlatformTools(youtube)).toEqual([
      expect.objectContaining({
        name: 'playlistsList',
        methodName: 'playlists',
        providers: ['youtube'],
      }),
    ]);
  });
});
