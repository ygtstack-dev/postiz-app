'use client';

import React, { useCallback, useEffect, useState } from 'react';
import useSWR from 'swr';
import i18next from 'i18next';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { Button } from '@gitroom/react/form/button';
import { Input } from '@gitroom/react/form/input';
import { Select } from '@gitroom/react/form/select';
import { useToaster } from '@gitroom/react/toaster/toaster';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { deleteDialog } from '@gitroom/react/helpers/delete.dialog';
import { useUser } from '@gitroom/frontend/components/layout/user.context';

interface AiSettings {
  configured: boolean;
  hasKey: boolean;
  model: string;
  monthlyLimit: number | null;
  spent: number;
  models: { id: string; name: string; input: number; output: number }[];
}

export const useAiSettings = () => {
  const fetch = useFetch();

  const load = useCallback(async () => {
    const res = await fetch('/settings/ai');
    if (!res.ok) {
      throw new Error(String(res.status));
    }
    return res.json();
  }, []);

  return useSWR<AiSettings>('ai-settings', load, {
    revalidateOnFocus: false,
  });
};

export const formatDollars = (dollars: number, digits = 2) =>
  new Intl.NumberFormat(i18next.resolvedLanguage, {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: digits && 2,
    maximumFractionDigits: digits,
  }).format(dollars);

// The text of an error of the assistant, from the code in what it says
export const useAiErrorText = () => {
  const t = useT();

  return useCallback(
    (error: string) => {
      switch (error.match(/ai_[a-z_]+/)?.[0]) {
        case 'ai_budget_reached':
          return t(
            'ai_budget_reached',
            'This could cost more than what is left of the monthly limit. Pick a cheaper model, or an admin can raise the limit in the settings.'
          );
        case 'ai_key_missing':
          return t('ai_key_missing', 'Enter an API key');
        case 'ai_key_refused':
          return t(
            'ai_key_refused',
            'Claude did not accept the API key. Check it in the settings.'
          );
        case 'ai_no_credit':
          return t(
            'ai_no_credit',
            'The Claude account has no credit left. Add credit in the Claude Console.'
          );
        case 'ai_model_unavailable':
          return t(
            'ai_model_unavailable',
            'The API key can not use this model. Pick another one.'
          );
        case 'ai_rate_limited':
          return t(
            'ai_rate_limited',
            'Too many requests to Claude. Try again in a minute.'
          );
        case 'ai_refused':
          return t(
            'ai_refused',
            'Claude refused to answer this. Try another text, or start a new chat with the assistant.'
          );
        case 'ai_unavailable':
          return t(
            'ai_unavailable',
            'Claude can not be reached right now. Try again in a few minutes.'
          );
        case 'ai_not_configured':
          return t(
            'ai_not_configured',
            'The assistant needs an API key. An admin can add one in the settings.'
          );
        case 'ai_file':
          return t(
            'ai_file',
            'The assistant can not read files. Start a new chat without one.'
          );
        default:
          return t('ai_failed', 'The assistant could not answer. Try again.');
      }
    },
    [t]
  );
};

const AiSettingsComponent = () => {
  const t = useT();
  const fetch = useFetch();
  const toaster = useToaster();
  const errorText = useAiErrorText();
  const user = useUser();
  const { data, error, mutate } = useAiSettings();
  const [apiKey, setApiKey] = useState('');
  const [model, setModel] = useState('');
  const [monthlyLimit, setMonthlyLimit] = useState('20');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (data) {
      setModel(data.model);
      setMonthlyLimit(String(data.monthlyLimit || 20));
    }
  }, [data?.model, data?.monthlyLimit]);

  const send = useCallback(
    async (options: RequestInit) => {
      setSaving(true);
      const response = await fetch('/settings/ai', options).catch(
        (): null => null
      );
      const answer = await response?.json().catch((): null => null);
      setSaving(false);
      if (!response?.ok || !answer) {
        toaster.show(
          answer?.code
            ? errorText(answer.code)
            : t('ai_settings_save_failed', 'Could not save the assistant'),
          'warning'
        );
        return;
      }
      setApiKey('');
      // the assistant of the post editor only connects when the page loads
      if (answer.configured !== data?.configured) {
        window.location.reload();
        return;
      }
      mutate(answer);
      toaster.show(t('settings_updated', 'Settings updated'), 'success');
    },
    [data, fetch, mutate, toaster, errorText, t]
  );

  const save = useCallback(() => {
    const limit = Number(monthlyLimit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 1000) {
      toaster.show(
        t(
          'ai_settings_limit_invalid',
          'Enter a limit in whole dollars between 1 and 1000'
        ),
        'warning'
      );
      return;
    }
    return send({
      method: 'PUT',
      body: JSON.stringify({
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
        model,
        monthlyLimit: limit,
      }),
    });
  }, [apiKey, model, monthlyLimit, send, toaster, t]);

  const remove = useCallback(async () => {
    if (
      await deleteDialog(
        t(
          'ai_settings_remove_confirm',
          'Remove the API key? The assistant stops using Claude.'
        ),
        t('ai_settings_remove', 'Remove the key')
      )
    ) {
      await send({ method: 'DELETE' });
    }
  }, [send, t]);

  if (!data) {
    return (
      <div className="my-[16px] mt-[16px] bg-sixth border-fifth border rounded-[4px] p-[24px]">
        {error ? (
          <div>
            {t(
              'ai_settings_error',
              'The settings of the assistant could not be loaded. Try again in a few minutes.'
            )}
          </div>
        ) : (
          <div className="animate-pulse">{t('loading', 'Loading...')}</div>
        )}
      </div>
    );
  }

  const isAdmin = user?.role !== 'USER';

  return (
    <div className="my-[16px] mt-[16px] bg-sixth border-fifth border rounded-[4px] p-[24px] flex flex-col gap-[24px]">
      <div className="flex flex-col">
        <div className="mt-[4px]">{t('ai_settings', 'Assistant')}</div>
        <div className="text-[12px] text-textItemBlur">
          {t(
            'ai_settings_description',
            'With an API key of your own the assistant runs on Claude and can read everything in Postiz: posts, numbers, comments, sets, automations and more. What it reads for an answer is sent to Anthropic. The same key also writes the comment in the weekly summary, drafts of replies and translations of videos, and all of it counts for the monthly limit. The key is stored encrypted and never shown again.'
          )}
        </div>
      </div>
      <div className="flex items-center justify-between gap-[24px] mobile:flex-col mobile:items-stretch mobile:gap-[8px]">
        <div className="flex flex-col flex-1">
          <div className="text-[14px]">
            {t('ai_settings_key', 'Claude API key')}
          </div>
          <div className="text-[12px] text-textItemBlur">
            {data.hasKey
              ? t(
                  'ai_settings_key_saved',
                  'A key is saved. Enter another one to replace it.'
                )
              : t(
                  'ai_settings_key_hint',
                  'Create one in the Claude Console (platform.claude.com) under API keys. It is billed separately from a Claude subscription.'
                )}
          </div>
        </div>
        {isAdmin && (
          <Input
            label=""
            name="apiKey"
            type="password"
            autoComplete="new-password"
            disableForm={true}
            removeError={true}
            className="w-[300px] mobile:w-full [&>input]:min-w-0"
            maxLength={500}
            placeholder={data.hasKey ? '••••••••••••' : 'sk-ant-...'}
            aria-label={t('ai_settings_key', 'Claude API key')}
            value={apiKey}
            onChange={(event) => setApiKey(event.target.value)}
          />
        )}
      </div>
      {(isAdmin || data.hasKey) && (
        <>
          <div className="flex items-center justify-between gap-[24px] mobile:flex-col mobile:items-stretch mobile:gap-[8px]">
            <div className="flex flex-col flex-1">
              <div className="text-[14px]">
                {t('ai_settings_model', 'Default model')}
              </div>
              <div className="text-[12px] text-textItemBlur">
                {t(
                  'ai_settings_model_hint',
                  'Everyone can pick another one in the chat. The prices are for a million tokens sent and written.'
                )}
              </div>
            </div>
            <Select
              label=""
              name="model"
              disableForm={true}
              hideErrors={true}
              disabled={!isAdmin}
              className="w-[300px] mobile:w-full"
              aria-label={t('ai_settings_model', 'Default model')}
              value={model}
              onChange={(event) => setModel(event.target.value)}
            >
              {data.models.map((p) => (
                <option key={p.id} value={p.id}>
                  {`${p.name} (${formatDollars(p.input)} / ${formatDollars(
                    p.output
                  )})`}
                </option>
              ))}
            </Select>
          </div>
          <div className="flex items-center justify-between gap-[24px] mobile:flex-col mobile:items-stretch mobile:gap-[8px]">
            <div className="flex flex-col flex-1">
              <div className="text-[14px]">
                {t('ai_settings_limit', 'Monthly limit in US dollars')}
              </div>
              <div className="text-[12px] text-textItemBlur">
                {t(
                  'ai_settings_limit_hint',
                  'A request is only sent when the most it can cost still fits. It starts again on the first day of the month (UTC).'
                )}
              </div>
            </div>
            <Input
              label=""
              name="monthlyLimit"
              type="number"
              disableForm={true}
              removeError={true}
              disabled={!isAdmin}
              className="w-[120px] mobile:w-full [&>input]:min-w-0"
              min={1}
              max={1000}
              aria-label={t('ai_settings_limit', 'Monthly limit in US dollars')}
              value={monthlyLimit}
              onChange={(event) => setMonthlyLimit(event.target.value)}
            />
          </div>
        </>
      )}
      {(data.hasKey || data.spent > 0) && (
        <div className="text-[12px] text-textItemBlur">
          {t('ai_settings_spent', 'Spent this month: {{spent}}', {
            interpolation: { escapeValue: false },
            spent: formatDollars(data.spent),
          })}
        </div>
      )}
      {isAdmin && (
        <div className="flex gap-[12px]">
          <Button
            type="button"
            loading={saving}
            disabled={!data.hasKey && !apiKey.trim()}
            onClick={save}
          >
            {t('save', 'Save')}
          </Button>
          {data.hasKey && (
            <Button
              type="button"
              secondary={true}
              disabled={saving}
              onClick={remove}
            >
              {t('ai_settings_remove', 'Remove the key')}
            </Button>
          )}
        </div>
      )}
    </div>
  );
};

export default AiSettingsComponent;
