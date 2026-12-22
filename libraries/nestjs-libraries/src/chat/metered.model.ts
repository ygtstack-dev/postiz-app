import {
  APICallError,
  type LanguageModelV3,
  type LanguageModelV3CallOptions,
  type LanguageModelV3Message,
  type LanguageModelV3StreamPart,
  type LanguageModelV3Usage,
} from '@ai-sdk/provider';

export interface ModelMeter {
  prepare(options: LanguageModelV3CallOptions): LanguageModelV3CallOptions;
  // false: the limit has no room for the call
  book(options: LanguageModelV3CallOptions): Promise<false | BookedCall>;
  errorCode(status?: number, message?: string): string;
}

export interface BookedCall {
  finish(usage: LanguageModelV3Usage, outcome: string): Promise<void>;
  // the call ended without a count of what it used
  fail(err: unknown): Promise<void>;
}

// An APICallError because the assistant asks it whether to try again. The one
// of the provider holds the whole prompt, and the assistant logs its errors.
const modelError = (code: string, from?: APICallError) =>
  new APICallError({
    message: code,
    url: '',
    requestBodyValues: {},
    statusCode: from?.statusCode,
    responseHeaders: from?.responseHeaders,
    isRetryable: !!from?.isRetryable,
  });

// The provider loads a file by its address, so what it costs is not known
// before. The assistant itself only sends text.
const holdsFile = ({ content }: LanguageModelV3Message) =>
  Array.isArray(content) &&
  content.some(
    (part) =>
      part.type === 'file' ||
      (part.type === 'tool-result' &&
        part.output.type === 'content' &&
        part.output.value.some((value) => value.type !== 'text'))
  );

// Every call of the assistant goes through the model (answers, tool steps,
// titles), so what is booked and counted here is all there is to pay
export const meteredModel = (
  model: LanguageModelV3,
  meter: ModelMeter
): LanguageModelV3 => {
  const start = async (options: LanguageModelV3CallOptions) => {
    if (options.prompt.some(holdsFile)) {
      throw modelError('ai_file');
    }
    const call = await meter.book(options);
    if (!call) {
      throw modelError('ai_budget_reached');
    }
    return call;
  };

  const failure = (err: unknown) => {
    // stopped by the user
    if ((err as Error)?.name === 'AbortError') {
      return err;
    }
    return APICallError.isInstance(err)
      ? modelError(meter.errorCode(err.statusCode, err.message), err)
      : modelError(meter.errorCode());
  };

  return {
    specificationVersion: 'v3',
    provider: model.provider,
    modelId: model.modelId,
    supportedUrls: model.supportedUrls,
    async doGenerate(raw) {
      const options = meter.prepare(raw);
      const call = await start(options);
      let result: Awaited<ReturnType<LanguageModelV3['doGenerate']>>;
      try {
        result = await model.doGenerate(options);
      } catch (err) {
        await call.fail(err);
        throw failure(err);
      }
      await call.finish(result.usage, result.finishReason.unified);
      if (result.finishReason.unified === 'content-filter') {
        throw modelError('ai_refused');
      }
      // the request repeats the prompt
      return { ...result, request: undefined };
    },
    async doStream(raw) {
      const options = meter.prepare(raw);
      const call = await start(options);
      let result: Awaited<ReturnType<LanguageModelV3['doStream']>>;
      try {
        result = await model.doStream(options);
      } catch (err) {
        await call.fail(err);
        throw failure(err);
      }

      const reader = result.stream.getReader();
      let ended = false;
      let broken: unknown;
      const end = async (run: () => Promise<void>) => {
        if (!ended) {
          ended = true;
          await run();
        }
      };

      return {
        response: result.response,
        stream: new ReadableStream<LanguageModelV3StreamPart>({
          async pull(controller) {
            try {
              const { done, value } = await reader.read();
              if (done) {
                await end(() => call.fail(broken));
                controller.close();
                return;
              }
              if (value.type === 'finish') {
                await end(() =>
                  call.finish(value.usage, value.finishReason.unified)
                );
                if (value.finishReason.unified === 'content-filter') {
                  controller.enqueue({
                    type: 'error',
                    error: modelError('ai_refused'),
                  });
                }
              }
              if (value.type === 'error') {
                broken = failure(value.error);
                controller.enqueue({ type: 'error', error: broken });
                return;
              }
              controller.enqueue(value);
            } catch (err) {
              await end(() => call.fail(err));
              controller.error(failure(err));
            }
          },
          async cancel(reason) {
            await end(() => call.fail(reason));
            await reader.cancel(reason);
          },
        }),
      };
    },
  };
};
