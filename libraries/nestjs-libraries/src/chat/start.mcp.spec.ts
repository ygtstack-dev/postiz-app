import { startMcp } from '@gitroom/nestjs-libraries/chat/start.mcp';
import { IntegrationManager } from '@gitroom/nestjs-libraries/integrations/integration.manager';

// only what startMcp asks of them, they need the whole application otherwise
jest.mock('@mastra/mcp', () => ({ MCPServer: class {} }));
jest.mock('@gitroom/nestjs-libraries/chat/mastra.service', () => ({
  MastraService: class {},
}));
jest.mock('@gitroom/nestjs-libraries/chat/load.tools.service', () => ({
  LoadToolsService: class {},
}));
jest.mock('@gitroom/nestjs-libraries/chat/mcp.relay.service', () => ({
  McpRelayService: class {},
}));
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/organizations/organization.service',
  () => ({ OrganizationService: class {} })
);
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/oauth/oauth.service',
  () => ({ OAuthService: class {}, selfHostedRelayEnabled: () => false })
);
// jest does not load packages that are only ES modules
jest.mock('nostr-tools', () => ({ SimplePool: class {} }));
jest.mock('file-type', () => ({ fileTypeFromBuffer: jest.fn() }), {
  virtual: true,
});

describe('startMcp, the addresses the clients sign in with', () => {
  const env = { ...process.env };
  afterEach(() => {
    process.env = { ...env };
  });

  const start = async (backendUrl: string) => {
    process.env.NEXT_PUBLIC_BACKEND_URL = backendUrl;
    process.env.FRONTEND_URL = 'https://postiz.example.com';
    const handlers: Record<string, any> = {};
    await startMcp({
      get: (token: any) =>
        token === IntegrationManager
          ? {
              getPlatforms: () => [{ identifier: 'youtube', name: 'YouTube' }],
            }
          : {
              mastra: async () => ({
                getAgent: () => ({ listTools: async () => ({}) }),
              }),
              loadTools: async () => ({}),
            },
      use: (paths: string | string[], handler: any) =>
        [paths].flat().forEach((path) => (handlers[path] = handler)),
    } as any);

    const ask = async (mount: string, path: string, baseUrl = mount) => {
      const answer: any = {};
      await handlers[mount](
        { method: 'GET', path, baseUrl, headers: {} },
        {
          setHeader: () => undefined,
          writeHead: (status: number, headers: any) =>
            Object.assign(answer, { status, headers }),
          end: (body: string) => (answer.body = JSON.parse(body)),
          json: (body: any) => (answer.body = body),
        },
        () => (answer.next = true)
      );
      return answer;
    };

    const path = '/mcp-oauth-dynamic-youtube';
    return {
      refused: (await ask(path, '/')).headers['WWW-Authenticate'],
      resource: (await ask('/.well-known/oauth-protected-resource', path)).body,
      server: (await ask('/.well-known/oauth-authorization-server', path)).body,
      general: await Promise.all(
        ['/mcp-oauth-dynamic', '/mcp-oauth-chatgpt'].map(
          async (path) =>
            (
              await ask('/.well-known/oauth-authorization-server', path)
            ).body.issuer
        )
      ),
    };
  };

  it('keeps the path of a backend that shares its address with the panel', async () => {
    const { refused, resource, server, general } = await start(
      'https://postiz.example.com/api'
    );
    const url = 'https://postiz.example.com/api/mcp-oauth-dynamic-youtube';

    expect(refused).toContain(
      'resource_metadata="https://postiz.example.com/.well-known/oauth-protected-resource/api/mcp-oauth-dynamic-youtube"'
    );
    expect(resource.resource).toBe(url);
    expect(resource.authorization_servers).toEqual([url]);
    expect(server.issuer).toBe(url);
    expect(server.token_endpoint).toBe(
      'https://postiz.example.com/api/oauth/token'
    );
    expect(general).toEqual([
      'https://postiz.example.com/api/mcp-oauth-dynamic',
      'https://postiz.example.com/api/mcp-oauth-chatgpt',
    ]);
  });

  it('is the same as before for a backend with its own address', async () => {
    for (const base of [
      'https://api.example.com',
      'https://api.example.com/',
    ]) {
      const { refused, resource, server, general } = await start(base);
      const url = 'https://api.example.com/mcp-oauth-dynamic-youtube';

      expect(refused).toContain(
        'resource_metadata="https://api.example.com/.well-known/oauth-protected-resource/mcp-oauth-dynamic-youtube"'
      );
      expect(resource.resource).toBe(url);
      expect(resource.authorization_servers).toEqual([url]);
      expect(server.issuer).toBe(url);
      expect(general).toEqual([
        'https://api.example.com/mcp-oauth-dynamic',
        'https://api.example.com/mcp-oauth-chatgpt',
      ]);
    }
  });
});
