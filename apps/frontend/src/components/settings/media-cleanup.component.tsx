'use client';

import React, { useCallback, useEffect, useState } from 'react';
import useSWR from 'swr';
import i18next from 'i18next';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { Slider } from '@gitroom/react/form/slider';
import { useToaster } from '@gitroom/react/toaster/toaster';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { getTimezone } from '@gitroom/frontend/components/layout/set.timezone';

interface MediaCleanup {
  enabled: boolean;
  days: number;
  lastRunAt: string | null;
  lastDeleted: number;
  lastFreedBytes: number;
  totalFreedBytes: number;
}

interface MediaCleanupPreview {
  count: number;
  bytes: number;
}

export const useMediaCleanup = () => {
  const fetch = useFetch();

  const load = useCallback(async () => {
    return (await fetch('/media/cleanup')).json();
  }, []);

  return useSWR<MediaCleanup>('media-cleanup', load, {
    revalidateOnFocus: false,
  });
};

export const useMediaCleanupPreview = (days: number) => {
  const fetch = useFetch();

  const load = useCallback(async () => {
    return (await fetch(`/media/cleanup/preview?days=${days}`)).json();
  }, [days]);

  return useSWR<MediaCleanupPreview>(
    days ? `media-cleanup-preview-${days}` : null,
    load,
    {
      revalidateOnFocus: false,
    }
  );
};

const validDays = (value: string) => {
  const days = Number(value);
  return Number.isInteger(days) && days >= 1 && days <= 365 ? days : null;
};

const formatSize = (bytes: number) => {
  const giga = bytes >= 1e9;
  return new Intl.NumberFormat(i18next.resolvedLanguage, {
    style: 'unit',
    unit: giga ? 'gigabyte' : 'megabyte',
    maximumFractionDigits: 1,
  }).format(giga ? bytes / 1e9 : bytes / 1e6);
};

const formatDate = (date: string) =>
  new Intl.DateTimeFormat(i18next.resolvedLanguage, {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: getTimezone(),
  }).format(new Date(date));

const MediaCleanupComponent = () => {
  const t = useT();
  const fetch = useFetch();
  const toaster = useToaster();
  const { data, isLoading, mutate } = useMediaCleanup();
  const [days, setDays] = useState('3');

  useEffect(() => {
    if (data) {
      setDays(String(data.days));
    }
  }, [data]);

  const [previewDays, setPreviewDays] = useState(0);
  useEffect(() => {
    const timer = setTimeout(
      () => setPreviewDays(validDays(days) || data?.days || 0),
      500
    );
    return () => clearTimeout(timer);
  }, [days, data]);
  const { data: preview } = useMediaCleanupPreview(previewDays);

  const save = useCallback(
    async (change: { enabled?: boolean; days?: number }) => {
      if (!data) {
        return;
      }
      const body = { enabled: data.enabled, days: data.days, ...change };
      const response = await fetch('/media/cleanup', {
        method: 'PUT',
        body: JSON.stringify(body),
      });
      if (!response.ok) {
        setDays(String(data.days));
        toaster.show(
          t('media_cleanup_save_failed', 'Could not save the media cleanup'),
          'warning'
        );
        return;
      }
      mutate(await response.json());
      toaster.show(t('settings_updated', 'Settings updated'), 'success');
    },
    [data, fetch, mutate, toaster, t]
  );

  const saveDays = useCallback(() => {
    const value = validDays(days);
    if (!data || value === data.days) {
      return;
    }
    if (!value) {
      setDays(String(data.days));
      toaster.show(
        t(
          'media_cleanup_days_invalid',
          'Enter a number of days between 1 and 365'
        ),
        'warning'
      );
      return;
    }
    save({ days: value });
  }, [days, data, save, toaster, t]);

  if (isLoading || !data) {
    return (
      <div className="my-[16px] mt-[16px] bg-sixth border-fifth border rounded-[4px] p-[24px]">
        <div className="animate-pulse">{t('loading', 'Loading...')}</div>
      </div>
    );
  }

  return (
    <div className="my-[16px] mt-[16px] bg-sixth border-fifth border rounded-[4px] p-[24px] flex flex-col gap-[24px]">
      <div className="mt-[4px]">{t('media_cleanup', 'Media Cleanup')}</div>
      <div className="flex items-center justify-between gap-[24px]">
        <div className="flex flex-col flex-1">
          <div className="text-[14px]">
            {t('media_cleanup_enabled', 'Delete the files of published posts')}
          </div>
          <div className="text-[12px] text-textItemBlur">
            {t(
              'media_cleanup_description',
              'Once a day, the files of posts published the days below ago are deleted from the server and removed from the media library. Files no post uses, and files a scheduled, failed or draft post, a set or a signature still uses, are kept.'
            )}
          </div>
        </div>
        <Slider
          value={data.enabled ? 'on' : 'off'}
          onChange={(value) => save({ enabled: value === 'on' })}
          fill={true}
          label={t(
            'media_cleanup_enabled',
            'Delete the files of published posts'
          )}
        />
      </div>
      <div className="flex items-center justify-between gap-[24px]">
        <div className="flex flex-col flex-1">
          <div className="text-[14px]">
            {t('media_cleanup_days', 'Days after publishing')}
          </div>
          <div className="text-[12px] text-textItemBlur">
            {preview
              ? t(
                  'media_cleanup_preview',
                  'If it ran now: {{files}} files, {{size}}',
                  { files: preview.count, size: formatSize(preview.bytes) }
                )
              : t('loading', 'Loading...')}
          </div>
        </div>
        <div className="w-[120px] bg-newBgColorInner h-[42px] border-newTableBorder border rounded-[8px] flex items-center">
          <input
            type="number"
            min={1}
            max={365}
            step={1}
            aria-label={t('media_cleanup_days', 'Days after publishing')}
            className="h-full w-full bg-transparent outline-none px-[16px] text-[14px] text-textColor"
            value={days}
            onChange={(event) => setDays(event.target.value)}
            onBlur={saveDays}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                saveDays();
              }
            }}
          />
        </div>
      </div>
      <div className="flex flex-col gap-[4px] text-[12px] text-textItemBlur">
        <div>
          {data.lastRunAt
            ? t(
                'media_cleanup_last_run',
                'Last run {{date}}: {{files}} files deleted, {{size}} freed',
                {
                  date: formatDate(data.lastRunAt),
                  files: data.lastDeleted,
                  size: formatSize(data.lastFreedBytes),
                }
              )
            : t('media_cleanup_never_ran', 'It has not run yet')}
        </div>
        <div>
          {t('media_cleanup_total', 'Freed in total: {{size}}', {
            size: formatSize(data.totalFreedBytes),
          })}
        </div>
      </div>
    </div>
  );
};

export default MediaCleanupComponent;
