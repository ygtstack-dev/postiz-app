import { createServer, IncomingMessage, Server } from 'http';
import { AddressInfo } from 'net';
import { Logger } from '@nestjs/common';
import { AiSettingsService } from '@gitroom/nestjs-libraries/database/prisma/ai-settings/ai-settings.service';
import { AuthService } from '@gitroom/helpers/auth/auth.service';

const usage = {
  input_tokens: 1000,
  cache_creation_input_tokens: 2000,
  cache_read_input_tokens: 10000,
  output_tokens: 500,
};
// Opus 5.6: 1000 * 4 + 2000 * 5 + 10000 * 0.2 + 500 * 20
const opusCost = 26000;

const events = (stop: string, counted = usage) => [
  {
    type: 'message_start',
    message: {
      id: 'msg_1',
      type: 'message',
      role: 'assistant',
      model: 'claude-opus-5-6',
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: { ...counted, output_tokens: 1 },
    },
  },
  {
    type: 'content_block_start',
    index: 0,
    content_block: { type: 'text', text: '' },
  },
  {
    type: 'content_block_delta',
    index: 0,
    delta: { type: 'text_delta', text: 'Hello' },
  },
  { type: 'content_block_stop', index: 0 },
  {
    type: 'message_delta',
    delta: { stop_reason: stop, stop_sequence: null },
    usage: counted,
  },
  { type: 'message_stop' },
];

describe('AiSettingsService', () => {
  const environment = { ...process.env };
  let server: Server;
  let requests: {
    path: string;
    headers: IncomingMessage['headers'];
    body: any;
  }[];
  // what the stand-in for the Claude API does with a request
  let answer: {
    status?: number;
    error?: { type: string; message: string };
    events?: any[];
    breaks?: boolean;
    hold?: Promise<void>;
  };
  let logged: jest.SpyInstance;

  beforeAll(async () => {
    server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(chunk as Buffer);
      }
      const body = Buffer.concat(chunks).toString();
      requests.push({
        path: req.url!,
        headers: req.headers,
        body: body ? JSON.parse(body) : null,
      });
      await answer.hold;
      if (answer.status) {
        res.writeHead(answer.status, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ type: 'error', error: answer.error }));
        return;
      }
      if (req.method === 'GET') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ type: 'model', id: req.url }));
        return;
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const event of answer.events || events('end_turn')) {
        res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      }
      if (answer.breaks) {
        setTimeout(() => res.destroy(), 20);
        return;
      }
      res.end();
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve)
    );
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  beforeEach(() => {
    requests = [];
    answer = {};
    process.env.JWT_SECRET = 'a-secret-only-for-this-test';
    process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${
      (server.address() as AddressInfo).port
    }/v1`;
    delete process.env.OPENAI_API_KEY;
    logged = jest.spyOn(Logger.prototype, 'log').mockImplementation();
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  });

  afterEach(() => {
    process.env = { ...environment };
    jest.restoreAllMocks();
  });

  // an address nothing listens on any more
  const closedPort = async () => {
    const closed = createServer();
    await new Promise<void>((resolve) =>
      closed.listen(0, '127.0.0.1', resolve)
    );
    const { port } = closed.address() as AddressInfo;
    await new Promise((resolve) => closed.close(resolve));
    return `http://127.0.0.1:${port}/v1`;
  };

  type Settings = {
    apiKey: string | null;
    model: string;
    monthlyLimit: number;
  };

  const setup = (settings: Partial<Settings> | null = {}, spent = 0) => {
    const saved: Record<string, Settings> = settings
      ? {
          'org-1': {
            apiKey: AuthService.fixedEncryption('sk-ant-stored'),
            model: 'claude-opus-5-6',
            monthlyLimit: 20,
            ...settings,
          },
        }
      : {};
    const usages: Record<string, number> = {
      [`org-1:${new Date().toISOString().slice(0, 7)}`]: spent,
    };
    const repository = {
      getSettings: jest.fn(async (org: string) => saved[org] || null),
      saveSettings: jest.fn(async (org: string, data: Partial<Settings>) => {
        saved[org] = { ...saved[org], ...data } as Settings;
      }),
      removeKey: jest.fn(async (org: string) => {
        saved[org].apiKey = null;
      }),
      getSpent: jest.fn(
        async (org: string, month: string) => usages[`${org}:${month}`] || 0
      ),
      // one statement in the database, so nothing runs in between here either
      book: jest.fn(
        async (org: string, month: string, amount: number, limit: number) => {
          const now = usages[`${org}:${month}`] || 0;
          if (now > limit - amount) {
            return false;
          }
          usages[`${org}:${month}`] = now + amount;
          return true;
        }
      ),
      settle: jest.fn(async (org: string, month: string, change: number) => {
        usages[`${org}:${month}`] += change;
      }),
    };
    const service = new AiSettingsService(repository as any);
    return {
      service,
      repository,
      saved,
      spent: (month = new Date().toISOString().slice(0, 7)) =>
        usages[`org-1:${month}`] || 0,
    };
  };

  const prompt = (text = 'Which episode did best?') => ({
    prompt: [
      { role: 'system' as const, content: 'You are an assistant' },
      { role: 'system' as const, content: 'It is noon' },
      { role: 'user' as const, content: [{ type: 'text' as const, text }] },
    ],
  });

  const read = async (stream: ReadableStream<any>) => {
    const parts: any[] = [];
    const reader = stream.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        return parts;
      }
      parts.push(value);
    }
  };

  const ask = async (service: AiSettingsService, model?: string) => {
    const claude = (await service.languageModel('org-1', model))!;
    return read((await claude.doStream(prompt())).stream);
  };

  describe('settings', () => {
    it('never answers the key, only that there is one', async () => {
      const { service } = setup({}, 1_250_000);

      const state = await service.get('org-1');

      expect(state).toMatchObject({
        configured: true,
        hasKey: true,
        model: 'claude-opus-5-6',
        monthlyLimit: 20,
        spent: 1.25,
      });
      expect(state.models.map((p) => p.id)).toEqual([
        'claude-opus-5-6',
        'claude-sonnet-5-6',
        'claude-haiku-5-5',
        'claude-fable-5-2',
      ]);
      expect(JSON.stringify(state)).not.toContain('sk-ant');
      expect(JSON.stringify(state)).not.toContain(
        AuthService.fixedEncryption('sk-ant-stored')
      );
    });

    it('is configured without a key when the server has OpenAI', async () => {
      const { service } = setup(null);
      expect(await service.get('org-1')).toMatchObject({
        configured: false,
        hasKey: false,
        model: 'claude-opus-5-6',
        spent: 0,
      });

      process.env.OPENAI_API_KEY = 'set';
      expect(await service.get('org-1')).toMatchObject({
        configured: true,
        hasKey: false,
      });
    });

    it('asks Claude about a new key and stores it encrypted', async () => {
      const { service, saved } = setup(null);

      await service.save('org-1', {
        apiKey: 'sk-ant-new',
        model: 'claude-sonnet-5-6',
        monthlyLimit: 5,
      });

      expect(requests).toHaveLength(1);
      expect(requests[0].path).toBe('/v1/models/claude-sonnet-5-6');
      expect(requests[0].headers['x-api-key']).toBe('sk-ant-new');
      expect(saved['org-1']).toEqual({
        apiKey: AuthService.fixedEncryption('sk-ant-new'),
        model: 'claude-sonnet-5-6',
        monthlyLimit: 5,
      });
    });

    it('asks again with the stored key for another model, not for another limit', async () => {
      const { service, saved } = setup();

      await service.save('org-1', {
        model: 'claude-opus-5-6',
        monthlyLimit: 30,
      });
      expect(requests).toHaveLength(0);
      expect(saved['org-1'].monthlyLimit).toBe(30);

      await service.save('org-1', {
        model: 'claude-haiku-5-5',
        monthlyLimit: 30,
      });
      expect(requests[0].headers['x-api-key']).toBe('sk-ant-stored');
      expect(saved['org-1']).toEqual({
        apiKey: AuthService.fixedEncryption('sk-ant-stored'),
        model: 'claude-haiku-5-5',
        monthlyLimit: 30,
      });
    });

    it.each([
      [401, 'authentication_error', 400, 'ai_key_refused'],
      [404, 'not_found_error', 400, 'ai_model_unavailable'],
      [529, 'overloaded_error', 503, 'ai_unavailable'],
    ])(
      'saves nothing when Claude answers %s',
      async (status, type, expected, code) => {
        const { service, repository } = setup(null);
        answer = { status, error: { type, message: 'no' } };

        const error = await service
          .save('org-1', {
            apiKey: 'sk-ant-new',
            model: 'claude-opus-5-6',
            monthlyLimit: 5,
          })
          .catch((err) => err);

        expect(error.getStatus()).toBe(expected);
        expect(error.getResponse().code).toBe(code);
        expect(repository.saveSettings).not.toHaveBeenCalled();
      }
    );

    it('saves nothing when Claude can not be reached or there is no key', async () => {
      const { service, repository } = setup(null);

      const missing = await service
        .save('org-1', { model: 'claude-opus-5-6', monthlyLimit: 5 })
        .catch((err) => err);
      expect(missing.getResponse().code).toBe('ai_key_missing');

      process.env.ANTHROPIC_BASE_URL = await closedPort();
      const unreachable = await service
        .save('org-1', {
          apiKey: 'sk-ant-new',
          model: 'claude-opus-5-6',
          monthlyLimit: 5,
        })
        .catch((err) => err);
      expect(unreachable.getStatus()).toBe(503);
      expect(repository.saveSettings).not.toHaveBeenCalled();
    });
  });

  describe('the model', () => {
    it('is none without a key', async () => {
      expect(await setup(null).service.languageModel('org-1')).toBeUndefined();
      expect(
        await setup({ apiKey: null }).service.languageModel('org-1')
      ).toBeUndefined();
    });

    it('is the one asked for, or the saved one for an unknown one', async () => {
      const { service } = setup();

      await ask(service, 'claude-haiku-5-5');
      await ask(service, 'gpt-6');
      await ask(service);

      expect(requests.map((p) => p.body.model)).toEqual([
        'claude-haiku-5-5',
        'claude-opus-5-6',
        'claude-opus-5-6',
      ]);
      expect(requests[0].headers['x-api-key']).toBe('sk-ant-stored');
    });

    it('is the first one when the saved one is not offered any more', async () => {
      const { service } = setup({ model: 'claude-retired' });

      await ask(service);

      expect(requests[0].body.model).toBe('claude-opus-5-6');
      expect((await service.get('org-1')).model).toBe('claude-opus-5-6');
    });

    it('caps the answer, keeps thinking from failing and caches the prompt', async () => {
      const { service } = setup();

      await ask(service);

      expect(requests[0].body).toMatchObject({
        max_tokens: 16000,
        thinking: {
          type: 'adaptive',
          block_binding: { prefix_mismatch_behavior: 'drop_block' },
        },
        output_config: { effort: 'medium' },
        cache_control: { type: 'ephemeral' },
        // what stays the same is read from the cache in the next conversation
        system: [
          {
            text: 'You are an assistant',
            cache_control: { type: 'ephemeral' },
          },
          { text: 'It is noon' },
        ],
      });
      expect(requests[0].body.system[1].cache_control).toBeUndefined();
      expect(requests[0].headers['anthropic-beta']).toContain(
        'thinking-binding-controls-2026-08-01'
      );
    });
  });

  describe('the monthly limit', () => {
    it('counts what Claude says the answer took', async () => {
      const { service, spent } = setup();

      const parts = await ask(service);

      expect(
        parts.filter((p) => p.type === 'text-delta').map((p) => p.delta)
      ).toEqual(['Hello']);
      expect(spent()).toBe(opusCost);
    });

    it('counts an answer that is not streamed too', async () => {
      const { service, spent } = setup();
      const claude = (await service.languageModel('org-1'))!;
      const inner = jest.spyOn(global, 'fetch').mockResolvedValue(
        new Response(
          JSON.stringify({
            id: 'msg_1',
            type: 'message',
            role: 'assistant',
            model: 'claude-opus-5-6',
            content: [{ type: 'text', text: 'Hello' }],
            stop_reason: 'end_turn',
            stop_sequence: null,
            usage,
          }),
          { headers: { 'content-type': 'application/json' } }
        )
      );

      const result = await claude.doGenerate(prompt());

      expect(result.content).toEqual([{ type: 'text', text: 'Hello' }]);
      expect(spent()).toBe(opusCost);
      inner.mockRestore();
    });

    it('takes the higher price of Haiku for a prompt above 100,000 tokens', async () => {
      const { service, spent } = setup();

      answer = {
        events: events('end_turn', {
          ...usage,
          cache_read_input_tokens: 97000,
        }),
      };
      await ask(service, 'claude-haiku-5-5');
      // 1000 * 0.1 + 2000 * 0.125 + 97000 * 0.01 + 500 * 0.5
      expect(spent()).toBe(1570);

      answer = {
        events: events('end_turn', {
          ...usage,
          cache_read_input_tokens: 97001,
        }),
      };
      await ask(service, 'claude-haiku-5-5');
      // 1000 * 0.5 + 2000 * 0.625 + 97001 * 0.05 + 500 * 2.5, rounded up
      expect(spent()).toBe(1570 + 7851);
    });

    it('does not call Claude when the most it can cost does not fit', async () => {
      // the longest answer alone is 16,000 * 20 = $0.32
      const { service, spent } = setup({ monthlyLimit: 1 }, 700_000);
      const claude = (await service.languageModel('org-1'))!;

      await expect(claude.doStream(prompt())).rejects.toMatchObject({
        message: 'ai_budget_reached',
        isRetryable: false,
      });
      await expect(claude.doGenerate(prompt())).rejects.toMatchObject({
        message: 'ai_budget_reached',
      });

      expect(requests).toHaveLength(0);
      expect(spent()).toBe(700_000);
    });

    it('does not let two calls at once share the last room', async () => {
      const { service, spent } = setup({ monthlyLimit: 1 }, 500_000);
      let go = () => undefined as void;
      answer = { hold: new Promise<void>((resolve) => (go = resolve)) };
      const claude = (await service.languageModel('org-1'))!;

      const first = claude.doStream(prompt());
      const second = claude.doStream(prompt());
      await expect(second).rejects.toMatchObject({
        message: 'ai_budget_reached',
      });
      go();
      await read((await first).stream);

      expect(requests).toHaveLength(1);
      expect(spent()).toBe(500_000 + opusCost);
    });

    it.each([
      [
        'a file of the user',
        {
          role: 'user' as const,
          content: [
            {
              type: 'file' as const,
              mediaType: 'application/pdf',
              data: new URL('https://files.example/long.pdf'),
            },
          ],
        },
      ],
      [
        'a picture of a tool',
        {
          role: 'tool' as const,
          content: [
            {
              type: 'tool-result' as const,
              toolCallId: 'call-1',
              toolName: 'tool',
              output: {
                type: 'content' as const,
                value: [
                  {
                    type: 'image-url' as const,
                    url: 'https://files.example/a.png',
                  },
                ],
              },
            },
          ],
        },
      ],
    ])('does not send %s, its cost is not known before', async (_, message) => {
      const { service, spent } = setup();
      const claude = (await service.languageModel('org-1'))!;

      await expect(
        claude.doStream({ prompt: [...prompt().prompt, message] })
      ).rejects.toMatchObject({ message: 'ai_file', isRetryable: false });
      expect(requests).toHaveLength(0);
      expect(spent()).toBe(0);
    });

    it('uses a limit changed in the middle of a conversation', async () => {
      const { service, saved } = setup({ monthlyLimit: 20 }, 2_000_000);
      const claude = (await service.languageModel('org-1'))!;
      saved['org-1'].monthlyLimit = 1;

      await expect(claude.doStream(prompt())).rejects.toMatchObject({
        message: 'ai_budget_reached',
      });
    });

    it.each([
      [
        401,
        'authentication_error',
        'invalid x-api-key',
        'ai_key_refused',
        false,
      ],
      [402, 'billing_error', 'pay first', 'ai_no_credit', false],
      [
        400,
        'invalid_request_error',
        'Your credit balance is too low to access the Anthropic API',
        'ai_no_credit',
        false,
      ],
      [400, 'invalid_request_error', 'max_tokens', 'ai_failed', false],
      [404, 'not_found_error', 'not there', 'ai_model_unavailable', false],
      [429, 'rate_limit_error', 'slow down', 'ai_rate_limited', true],
      [529, 'overloaded_error', 'busy', 'ai_unavailable', true],
    ])(
      'counts nothing for a refused call (%s %s, %s)',
      async (status, type, message, code, isRetryable) => {
        const { service, spent } = setup({}, 5);
        answer = { status, error: { type, message } };
        const claude = (await service.languageModel('org-1'))!;

        const error = await claude
          .doStream(prompt('a private question'))
          .then(() => null)
          .catch((err) => err);

        expect(error).toMatchObject({ message: code, isRetryable });
        // the caller logs its errors, the question must not be in one
        expect(JSON.stringify(error)).not.toContain('a private question');
        const line = logged.mock.calls[0][0];
        expect(JSON.parse(line)).toMatchObject({
          outcome: 'failed',
          cost: 0,
          code,
          status,
        });
        expect(line).not.toContain(message);
        expect(spent()).toBe(5);
      }
    );

    it('counts nothing when Claude was never reached', async () => {
      process.env.ANTHROPIC_BASE_URL = await closedPort();
      const { service, spent } = setup();
      const claude = (await service.languageModel('org-1'))!;

      await expect(claude.doStream(prompt())).rejects.toMatchObject({
        message: 'ai_unavailable',
      });
      expect(spent()).toBe(0);
    });

    it('keeps the booking of an answer that broke halfway', async () => {
      const { service, spent } = setup();
      answer = { events: events('end_turn').slice(0, 3), breaks: true };
      const claude = (await service.languageModel('org-1'))!;

      await expect(
        read((await claude.doStream(prompt())).stream)
      ).rejects.toMatchObject({ message: 'ai_unavailable' });

      expect(spent()).toBeGreaterThan(320_000);
    });

    it('keeps the booking of an answer Claude broke off, and logs it as failed', async () => {
      const { service, spent } = setup();
      answer = {
        events: [
          ...events('end_turn').slice(0, 3),
          {
            type: 'error',
            error: { type: 'overloaded_error', message: 'busy right now' },
          },
        ],
      };

      const parts = await ask(service);

      expect(parts.find((p) => p.type === 'error').error.message).toBe(
        'ai_unavailable'
      );
      expect(spent()).toBeGreaterThan(320_000);
      expect(JSON.parse(logged.mock.calls[0][0])).toMatchObject({
        outcome: 'failed',
        code: 'ai_unavailable',
        cost: spent() / 1_000_000,
      });
    });

    it('keeps the booking of an answer the user stopped', async () => {
      const { service, spent } = setup();
      answer = { events: events('end_turn').slice(0, 3), breaks: true };
      const claude = (await service.languageModel('org-1'))!;

      const { stream } = await claude.doStream(prompt());
      await stream.cancel();

      expect(spent()).toBeGreaterThan(320_000);
      expect(JSON.parse(logged.mock.calls[0][0]).outcome).toBe('stopped');
    });

    it('corrects the month the call started in', async () => {
      jest
        .useFakeTimers({
          doNotFake: ['nextTick', 'setImmediate', 'setTimeout'],
        })
        .setSystemTime(new Date('2026-12-31T23:59:59.000Z'));
      try {
        const { service, spent, repository } = setup();
        let go = () => undefined as void;
        answer = { hold: new Promise<void>((resolve) => (go = resolve)) };
        const running = ask(service);
        for (let i = 0; i < 200 && !requests.length; i++) {
          await new Promise((resolve) => setTimeout(resolve, 5));
        }
        jest.setSystemTime(new Date('2027-01-01T00:00:10.000Z'));
        go();
        await running;

        expect(repository.settle.mock.calls[0][1]).toBe('2026-12');
        expect(spent('2026-12')).toBe(opusCost);
        expect(spent('2027-01')).toBe(0);
      } finally {
        jest.useRealTimers();
      }
    });

    it('still answers when the correction can not be saved', async () => {
      const { service, repository } = setup();
      repository.settle.mockRejectedValue(new Error('database'));

      const parts = await ask(service);

      expect(parts.at(-1).type).toBe('finish');
    });
  });

  it('tells a refused answer from a finished one', async () => {
    const { service, spent } = setup();
    answer = { events: events('refusal') };

    const parts = await ask(service);

    expect(parts.find((p) => p.type === 'error').error.message).toBe(
      'ai_refused'
    );
    expect(spent()).toBe(opusCost);
  });

  it('logs what a call took, never what was said', async () => {
    const { service } = setup();

    await ask(service);

    expect(logged).toHaveBeenCalledTimes(1);
    const line = logged.mock.calls[0][0];
    expect(JSON.parse(line)).toMatchObject({
      organization: 'org-1',
      model: 'claude-opus-5-6',
      outcome: 'stop',
      cost: opusCost / 1_000_000,
      input: 13000,
      cached: 10000,
      output: 500,
    });
    expect(line).not.toContain('episode');
    expect(line).not.toContain('Hello');
    expect(line).not.toContain('sk-ant');
  });
});
