import { createAnthropic } from '@ai-sdk/anthropic';
import {
  APICallError,
  type LanguageModelV3CallOptions,
} from '@ai-sdk/provider';
import {
  AiModel,
  AiProvider,
} from '@gitroom/nestjs-libraries/chat/ai.provider.interface';

// The prices were checked on 2026-12-22:
// https://platform.claude.com/docs/en/about-claude/pricing
const models: AiModel[] = [
  {
    id: 'claude-opus-5-6',
    name: 'Claude Opus 5.6',
    price: { input: 4, cacheWrite: 5, cacheRead: 0.2, output: 20 },
  },
  {
    id: 'claude-sonnet-5-6',
    name: 'Claude Sonnet 5.6',
    price: { input: 2, cacheWrite: 2.5, cacheRead: 0.1, output: 10 },
  },
  {
    id: 'claude-haiku-5-5',
    name: 'Claude Haiku 5.5',
    price: { input: 0.1, cacheWrite: 0.125, cacheRead: 0.01, output: 0.5 },
    longPrompt: {
      above: 100000,
      price: { input: 0.5, cacheWrite: 0.625, cacheRead: 0.05, output: 2.5 },
    },
  },
  {
    id: 'claude-fable-5-2',
    name: 'Claude Fable 5.2',
    price: { input: 8, cacheWrite: 10, cacheRead: 0.2, output: 40 },
  },
];

const maxOutputTokens = 16000;

const cacheControl = { type: 'ephemeral' };

const prepare: AiProvider['prepare'] = (options) => ({
  ...options,
  // the first instructions are the same in every conversation, so they are
  // read from the cache, which costs a fraction
  prompt: options.prompt.map((message, index) =>
    index === 0 && message.role === 'system'
      ? { ...message, providerOptions: { anthropic: { cacheControl } } }
      : message
  ),
  maxOutputTokens: Math.min(
    options.maxOutputTokens || maxOutputTokens,
    maxOutputTokens
  ),
  providerOptions: {
    ...options.providerOptions,
    anthropic: {
      effort: 'medium',
      cacheControl,
      // the instructions hold the time, so older thinking no longer fits the
      // conversation: without this Claude refuses the whole request
      thinking: {
        type: 'adaptive',
        blockBinding: { prefixMismatchBehavior: 'drop_block' },
      },
      ...options.providerOptions?.anthropic,
    },
  },
});

const cost = (
  id: string,
  tokens: { input: number; write: number; read: number; output: number }
) => {
  const model = models.find((p) => p.id === id)!;
  const long =
    model.longPrompt &&
    tokens.input + tokens.write + tokens.read > model.longPrompt.above;
  const price = long ? model.longPrompt!.price : model.price;
  return Math.ceil(
    // the prices have three decimals at most, floats add a few more
    +(
      tokens.input * price.input +
      tokens.write * price.cacheWrite +
      tokens.read * price.cacheRead +
      tokens.output * price.output
    ).toFixed(3)
  );
};

const usageCost: AiProvider['cost'] = (id, usage) =>
  cost(id, {
    input: usage.inputTokens.noCache || 0,
    write: usage.inputTokens.cacheWrite || 0,
    read: usage.inputTokens.cacheRead || 0,
    output: usage.outputTokens.total || 0,
  });

// The most a call can cost: text has more than two bytes for a token
const maxCost = (id: string, options: LanguageModelV3CallOptions) =>
  cost(id, {
    input: 0,
    write: Math.ceil(
      Buffer.byteLength(
        JSON.stringify([options.prompt, options.tools, options.responseFormat])
      ) / 2
    ),
    read: 0,
    output: options.maxOutputTokens!,
  });

const errorCode = (status?: number, message = '') => {
  if (status === 402 || /credit balance/i.test(message)) {
    return 'ai_no_credit';
  }
  if (status === 401 || status === 403) {
    return 'ai_key_refused';
  }
  if (status === 404) {
    return 'ai_model_unavailable';
  }
  if (status === 429) {
    return 'ai_rate_limited';
  }
  return status && status >= 400 && status < 500
    ? 'ai_failed'
    : 'ai_unavailable';
};

// Claude answered with an error or was never reached: nothing to pay. An
// answer that broke halfway is an error too, with the status 200 it began with
const costsNothing = (err: unknown) =>
  (APICallError.isInstance(err) && (err.statusCode || 0) >= 400) ||
  [
    'ECONNREFUSED',
    'ENOTFOUND',
    'EAI_AGAIN',
    'UND_ERR_CONNECT_TIMEOUT',
  ].includes((err as { cause?: { code?: string } })?.cause?.code || '');

// Reads the model with the key, which is free
const checkKey = async (apiKey: string, model: string) => {
  try {
    const response = await fetch(
      `${
        process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com/v1'
      }/models/${model}`,
      {
        headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
        signal: AbortSignal.timeout(15000),
      }
    );
    return response.ok ? undefined : errorCode(response.status);
  } catch (err) {
    return 'ai_unavailable';
  }
};

export const claudeProvider: AiProvider = {
  models,
  model: (apiKey, id) => createAnthropic({ apiKey })(id),
  prepare,
  cost: usageCost,
  maxCost,
  errorCode,
  costsNothing,
  checkKey,
};
