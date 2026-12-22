import type {
  LanguageModelV3,
  LanguageModelV3CallOptions,
  LanguageModelV3Usage,
} from '@ai-sdk/provider';

// US dollars for a million tokens, so millionths of a dollar for one
export interface AiPrice {
  input: number;
  cacheWrite: number;
  cacheRead: number;
  output: number;
}

export interface AiModel {
  id: string;
  name: string;
  price: AiPrice;
  // the whole call costs this once its prompt is longer
  longPrompt?: { above: number; price: AiPrice };
}

// Costs are in millionths of a dollar
export interface AiProvider {
  // the first one is the default
  models: AiModel[];
  model(apiKey: string, id: string): LanguageModelV3;
  prepare(options: LanguageModelV3CallOptions): LanguageModelV3CallOptions;
  cost(id: string, usage: LanguageModelV3Usage): number;
  maxCost(id: string, options: LanguageModelV3CallOptions): number;
  // what the frontend translates
  errorCode(status?: number, message?: string): string;
  costsNothing(err: unknown): boolean;
  // nothing when the key can use the model, else the code of the error
  checkKey(apiKey: string, model: string): Promise<string | undefined>;
}
