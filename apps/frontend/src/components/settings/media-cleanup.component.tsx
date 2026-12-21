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
  unattached: boolean;
  lastRunAt: string | null;
  lastDeleted: number;
  lastFreedBytes: number;
  totalFreedBytes: number;
}

interface MediaCleanupTotal {
  count: number;
  bytes: number;
}

interface MediaCleanupPreview extends MediaCleanupTotal {
  groups: Record<
    'published' | 'deleted' | 'detached' | 'unattached',
    MediaCleanupTotal
  >;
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
  const { data: preview, mutate: mutatePreview } =
    useMediaCleanupPreview(previewDays);

  const save = useCallback(
    async (change: {
      enabled?: boolean;
      days?: number;
      unattached?: boolean;
    }) => {
      if (!data) {
        return;
      }
      const body = {
        enabled: data.enabled,
        days: data.days,
        unattached: data.unattached,
        ...change,
      };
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
      // the total counts the unused uploads only while they are cleaned
      if (change.unattached !== undefined) {
        mutatePreview();
      }
      toaster.show(t('settings_updated', 'Settings updated'), 'success');
    },
    [data, fetch, mutate, mutatePreview, toaster, t]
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
            {t(
              'media_cleanup_enabled',
              'Delete the files posts no longer need'
            )}
          </div>
          <div className="text-[12px] text-textItemBlur">
            {t(
              'media_cleanup_description',
              'Once a day, a file is deleted from the server and removed from the media library the days below after its last post was published or deleted, or after an edit took it out of its post. Files a scheduled, failed, draft or repeating post, a set or a signature uses are always kept.'
            )}
          </div>
        </div>
        <Slider
          value={data.enabled ? 'on' : 'off'}
          onChange={(value) => save({ enabled: value === 'on' })}
          fill={true}
          label={t(
            'media_cleanup_enabled',
            'Delete the files posts no longer need'
          )}
        />
      </div>
      <div className="flex items-center justify-between gap-[24px]">
        <div className="flex flex-col flex-1">
          <div className="text-[14px]">
            {t('media_cleanup_days', 'Days after a file is no longer needed')}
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
            aria-label={t(
              'media_cleanup_days',
              'Days after a file is no longer needed'
            )}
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
      <div className="flex items-center justify-between gap-[24px]">
        <div className="flex flex-col flex-1">
          <div className="text-[14px]">
            {t(
              'media_cleanup_unattached',
              'Also delete uploads no post ever used'
            )}
          </div>
          <div className="text-[12px] text-textItemBlur">
            {t(
              'media_cleanup_unattached_description',
              'Files uploaded to the media library and never attached to a post are deleted the days above after their upload.'
            )}
          </div>
        </div>
        <Slider
          value={data.unattached ? 'on' : 'off'}
          onChange={(value) => save({ unattached: value === 'on' })}
          fill={true}
          label={t(
            'media_cleanup_unattached',
            'Also delete uploads no post ever used'
          )}
        />
      </div>
      {!!preview?.groups && (
        <div className="flex flex-col gap-[4px] text-[12px] text-textItemBlur">
          <div>
            {t(
              'media_cleanup_group_published',
              'Published posts: {{files}} files, {{size}}',
              {
                files: preview.groups.published.count,
                size: formatSize(preview.groups.published.bytes),
              }
            )}
          </div>
          <div>
            {t(
              'media_cleanup_group_deleted',
              'Deleted posts: {{files}} files, {{size}}',
              {
                files: preview.groups.deleted.count,
                size: formatSize(preview.groups.deleted.bytes),
              }
            )}
          </div>
          <div>
            {t(
              'media_cleanup_group_detached',
              'Taken out of a post: {{files}} files, {{size}}',
              {
                files: preview.groups.detached.count,
                size: formatSize(preview.groups.detached.bytes),
              }
            )}
          </div>
          <div>
            {data.unattached
              ? t(
                  'media_cleanup_group_unattached',
                  'Never used in a post: {{files}} files, {{size}}',
                  {
                    files: preview.groups.unattached.count,
                    size: formatSize(preview.groups.unattached.bytes),
                  }
                )
              : t(
                  'media_cleanup_group_unattached_off',
                  'Never used in a post, kept while the option above is off: {{files}} files, {{size}}',
                  {
                    files: preview.groups.unattached.count,
                    size: formatSize(preview.groups.unattached.bytes),
                  }
                )}
          </div>
        </div>
      )}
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
