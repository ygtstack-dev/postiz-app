import { HttpException, Injectable, Logger } from '@nestjs/common';
import type { APICallError, LanguageModelV3 } from '@ai-sdk/provider';
import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc';
import { AuthService } from '@gitroom/helpers/auth/auth.service';
import { AiSettingsRepository } from '@gitroom/nestjs-libraries/database/prisma/ai-settings/ai-settings.repository';
import { AiSettingsDto } from '@gitroom/nestjs-libraries/dtos/settings/ai.settings.dto';
import {
  BookedCall,
  meteredModel,
} from '@gitroom/nestjs-libraries/chat/metered.model';
import { AiProvider } from '@gitroom/nestjs-libraries/chat/ai.provider.interface';
import { claudeProvider } from '@gitroom/nestjs-libraries/chat/claude.provider';

dayjs.extend(utc);

const provider: AiProvider = claudeProvider;

// spent is kept in millionths of a dollar
const dollar = 1000000;

@Injectable()
export class AiSettingsService {
  private readonly _logger = new Logger(AiSettingsService.name);

  constructor(private _aiSettingsRepository: AiSettingsRepository) {}

  private month() {
    return dayjs.utc().format('YYYY-MM');
  }

  // the first of these that is offered, a saved one can be gone
  private offered(...ids: (string | undefined)[]) {
    return (
      ids.find((id) => provider.models.some((p) => p.id === id)) ||
      provider.models[0].id
    );
  }

  async get(orgId: string) {
    const [settings, spent] = await Promise.all([
      this._aiSettingsRepository.getSettings(orgId),
      this._aiSettingsRepository.getSpent(orgId, this.month()),
    ]);

    return {
      configured: !!settings?.apiKey || !!process.env.OPENAI_API_KEY,
      hasKey: !!settings?.apiKey,
      model: this.offered(settings?.model),
      monthlyLimit: settings?.monthlyLimit || null,
      spent: spent / dollar,
      models: provider.models.map(({ id, name, price }) => ({
        id,
        name,
        input: price.input,
        output: price.output,
      })),
    };
  }

  async save(orgId: string, body: AiSettingsDto) {
    const settings = await this._aiSettingsRepository.getSettings(orgId);
    const apiKey =
      body.apiKey ||
      (settings?.apiKey && AuthService.fixedDecryption(settings.apiKey));
    if (!apiKey) {
      throw new HttpException(
        { code: 'ai_key_missing', message: 'An API key is needed' },
        400
      );
    }

    if (body.apiKey || body.model !== settings?.model) {
      const code = await provider.checkKey(apiKey, body.model);
      if (code) {
        throw new HttpException(
          { code, message: 'The key was not accepted for this model' },
          ['ai_unavailable', 'ai_rate_limited'].includes(code) ? 503 : 400
        );
      }
    }

    await this._aiSettingsRepository.saveSettings(orgId, {
      apiKey: AuthService.fixedEncryption(apiKey),
      model: body.model,
      monthlyLimit: body.monthlyLimit,
    });
    return this.get(orgId);
  }

  async removeKey(orgId: string) {
    await this._aiSettingsRepository.removeKey(orgId);
    return this.get(orgId);
  }

  // The model of the organization's own key, nothing without one. Its calls
  // are counted, and none starts that does not fit in the monthly limit.
  async languageModel(
    orgId: string,
    requested?: string,
    use = 'assistant'
  ): Promise<LanguageModelV3 | undefined> {
    const settings = await this._aiSettingsRepository.getSettings(orgId);
    if (!settings?.apiKey) {
      return undefined;
    }

    const id = this.offered(requested, settings.model);
    return meteredModel(
      provider.model(AuthService.fixedDecryption(settings.apiKey), id),
      {
        prepare: provider.prepare,
        errorCode: provider.errorCode,
        book: (options) =>
          this.book(orgId, id, use, provider.maxCost(id, options)),
      }
    );
  }

  private async book(
    orgId: string,
    model: string,
    use: string,
    amount: number
  ): Promise<false | BookedCall> {
    const started = Date.now();
    const month = this.month();
    const log = (outcome: string, cost: number, more: object = {}) =>
      this._logger.log(
        JSON.stringify({
          organization: orgId,
          use,
          model,
          outcome,
          cost: cost / dollar,
          ms: Date.now() - started,
          ...more,
        })
      );
    // a correction that is lost leaves the month too high, never the answer
    // unsent
    const settle = (cost: number) =>
      this._aiSettingsRepository
        .settle(orgId, month, cost - amount)
        .catch((err) =>
          this._logger.warn(`Could not correct the cost of a call: ${err}`)
        );

    const settings = await this._aiSettingsRepository.getSettings(orgId);
    if (
      !(await this._aiSettingsRepository.book(
        orgId,
        month,
        amount,
        (settings?.monthlyLimit || 0) * dollar
      ))
    ) {
      log('ai_budget_reached', 0);
      return false;
    }

    return {
      finish: async (usage, outcome) => {
        const cost = provider.cost(model, usage);
        await settle(cost);
        log(outcome, cost, {
          input: usage.inputTokens.total,
          cached: usage.inputTokens.cacheRead,
          output: usage.outputTokens.total,
        });
      },
      fail: async (err) => {
        const free = provider.costsNothing(err);
        if (free) {
          await settle(0);
        }
        // not the message itself, it can repeat what was sent
        const { name, message, statusCode } = (err || {}) as APICallError;
        if (!name || name === 'AbortError') {
          log('stopped', amount);
          return;
        }
        log('failed', free ? 0 : amount, {
          code: provider.errorCode(statusCode, message),
          status: statusCode,
          error: name,
        });
      },
    };
  }
}
