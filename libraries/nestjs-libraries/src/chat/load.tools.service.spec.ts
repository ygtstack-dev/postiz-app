import { createTool } from '@mastra/core/tools';
import { RequestContext } from '@mastra/core/di';
import { LoadToolsService } from '@gitroom/nestjs-libraries/chat/load.tools.service';
import { runWithContext } from '@gitroom/nestjs-libraries/chat/async.storage';

// jest does not load the packages that are only ES modules
jest.mock('@sindresorhus/slugify', () => ({}));
jest.mock('p-map', () => ({}));
jest.mock('tokenx', () => ({}));
jest.mock('@gitroom/nestjs-libraries/chat/mastra.store', () => {
  const { InMemoryStore } = require('@mastra/core/storage');
  return { pStore: new InMemoryStore() };
});
jest.mock('@gitroom/nestjs-libraries/chat/tools/tool.list', () => ({
  toolList: ['shared', 'widget', 'private'],
}));
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/ai-settings/ai-settings.service',
  () => ({ AiSettingsService: class {} })
);

describe('LoadToolsService', () => {
  const tool = (name: string, more: object = {}) => ({
    name,
    run: () =>
      createTool({ id: name, description: name, execute: async () => ({}) }),
    ...more,
  });

  const setup = (languageModel = jest.fn()) => {
    const tools: Record<string, any> = {
      shared: tool('sharedTool', { perPlatform: true }),
      widget: tool('widgetTool', { mcpOnly: true }),
      private: tool('privateTool', {
        assistantOnly: true,
        perPlatform: true,
        platformTools: () => ({ privateLookup: {} }),
      }),
    };
    return new LoadToolsService(
      { get: (name: string) => tools[name] } as any,
      { languageModel } as any
    );
  };

  const context = (values: Record<string, string> = {}) =>
    new RequestContext(Object.entries(values)) as any;

  const claude = {
    specificationVersion: 'v3',
    provider: 'anthropic.messages',
    modelId: 'claude-opus-5-6',
    supportedUrls: {},
    doGenerate: jest.fn(),
    doStream: jest.fn(),
  };

  it('keeps the tools of the assistant from MCP clients', async () => {
    const service = setup();
    const agent = await service.agent();

    // what the MCP server is started with, and the agent it exposes
    expect(Object.keys(await agent.listTools())).toEqual(['sharedTool']);
    expect(Object.keys(await service.loadTools(true))).toEqual(['widgetTool']);
    expect(
      Object.keys(
        await agent.listTools({ requestContext: context({ ui: 'false' }) })
      )
    ).toEqual(['sharedTool']);
    // a self-hosted instance is not asked for a tool it would never show
    expect(service.coreToolNames()).toEqual(['sharedTool']);
  });

  it('keeps them from the MCP clients of a single platform too', async () => {
    const service = setup();
    const platform = {
      identifier: 'youtube',
      name: 'YouTube',
      providers: ['youtube'],
    };

    expect(Object.keys(await service.loadTools(false, platform))).toEqual([
      'sharedTool',
    ]);
    // a tool that can't be limited to the platform is left out
    expect(await service.loadTools(true, platform)).toEqual({});
  });

  it('gives them to the assistant of an organization with its own key', async () => {
    const agent = await setup().agent();

    expect(
      Object.keys(
        await agent.listTools({ requestContext: context({ ownKey: 'true' }) })
      )
    ).toEqual(['sharedTool', 'privateTool']);
    expect(
      await agent.getInstructions({
        requestContext: context({ ownKey: 'true' }),
      })
    ).toEqual([
      expect.objectContaining({
        role: 'system',
        content: expect.stringContaining('organizationDataTool'),
      }),
      expect.anything(),
    ]);
    expect(
      JSON.stringify(await agent.getInstructions({ requestContext: context() }))
    ).not.toContain('organizationDataTool');
  });

  it('answers with the model of the organization, the one picked in the chat', async () => {
    const languageModel = jest.fn().mockResolvedValue(claude);
    const agent = await setup(languageModel).agent();

    const model = await agent.getModel({
      requestContext: context({
        organization: JSON.stringify({ id: 'org-1' }),
        model: 'claude-haiku-5-5',
      }),
    });

    expect(model.modelId).toBe('claude-opus-5-6');
    expect(languageModel).toHaveBeenCalledWith('org-1', 'claude-haiku-5-5');
  });

  it('knows the organization of an MCP client too', async () => {
    const languageModel = jest.fn().mockResolvedValue(claude);
    const agent = await setup(languageModel).agent();

    await runWithContext(
      { requestId: 'request', auth: { id: 'org-2' } },
      async () => agent.getModel({ requestContext: context() })
    );

    expect(languageModel).toHaveBeenCalledWith('org-2', undefined);
  });

  it('keeps the model it had without a key or an organization', async () => {
    const languageModel = jest.fn().mockResolvedValue(undefined);
    const agent = await setup(languageModel).agent();

    const model = await agent.getModel({
      requestContext: context({
        organization: JSON.stringify({ id: 'org-1' }),
      }),
    });
    expect([model.provider, model.modelId]).toEqual([
      expect.stringContaining('openai'),
      'gpt-6.2-sol',
    ]);

    languageModel.mockClear();
    expect((await agent.getModel()).modelId).toBe('gpt-6.2-sol');
    expect(languageModel).not.toHaveBeenCalled();
  });

  it('does not read the data with another key once the own one is gone', async () => {
    const agent = await setup(jest.fn().mockResolvedValue(undefined)).agent();

    await expect(
      (async () =>
        agent.getModel({
          requestContext: context({
            organization: JSON.stringify({ id: 'org-1' }),
            ownKey: 'true',
          }),
        }))()
    ).rejects.toThrow('ai_not_configured');
  });

  it('puts what changes after what can be cached', async () => {
    const agent = await setup().agent();

    const instructions = (await agent.getInstructions({
      requestContext: context({ ui: 'true' }),
    })) as any[];

    expect(instructions).toHaveLength(2);
    expect(instructions[0].content).toContain('You are an agent that helps');
    expect(instructions[0].content).not.toContain('Date (UTC)');
    expect(instructions[1].content).toMatch(
      /Date \(UTC\): \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/
    );
  });
});
