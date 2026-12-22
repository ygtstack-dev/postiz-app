'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import useSWR from 'swr';
import i18next from 'i18next';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { Slider } from '@gitroom/react/form/slider';
import { Input } from '@gitroom/react/form/input';
import { useToaster } from '@gitroom/react/toaster/toaster';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { getTimezone } from '@gitroom/frontend/components/layout/set.timezone';
import { formatFileSize } from '@gitroom/frontend/components/media/format.file.size';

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
  > & { removed?: MediaCleanupTotal };
}

export const useMediaCleanup = () => {
  const fetch = useFetch();

  const load = useCallback(async () => {
    const res = await fetch('/media/cleanup');
    if (!res.ok) {
      throw new Error(String(res.status));
    }
    return res.json();
  }, []);

  return useSWR<MediaCleanup>('media-cleanup', load, {
    revalidateOnFocus: false,
  });
};

export const useMediaCleanupPreview = (days: number) => {
  const fetch = useFetch();

  const load = useCallback(async () => {
    const res = await fetch(`/media/cleanup/preview?days=${days}`);
    if (!res.ok) {
      throw new Error(String(res.status));
    }
    return res.json();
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

const formatDate = (date: string) =>
  new Intl.DateTimeFormat(i18next.resolvedLanguage, {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: getTimezone(),
  }).format(new Date(date));

const formatCount = (count: number) =>
  new Intl.NumberFormat(i18next.resolvedLanguage).format(count);

const MediaCleanupComponent = () => {
  const t = useT();
  const fetch = useFetch();
  const toaster = useToaster();
  const { data, error, mutate } = useMediaCleanup();
  const [days, setDays] = useState('3');

  // the answers of the server in order, the next save starts from the last one
  const saved = useRef(data);
  const saving = useRef<Promise<void>>(Promise.resolve());
  useEffect(() => {
    saved.current = data;
  }, [data]);

  useEffect(() => {
    if (data) {
      setDays(String(data.days));
    }
  }, [data?.days]);

  const [previewDays, setPreviewDays] = useState(0);
  useEffect(() => {
    const timer = setTimeout(
      () => setPreviewDays(validDays(days) || data?.days || 0),
      500
    );
    return () => clearTimeout(timer);
  }, [days, data]);
  const {
    data: preview,
    error: previewError,
    mutate: mutatePreview,
  } = useMediaCleanupPreview(previewDays);

  const save = useCallback(
    (change: { enabled?: boolean; days?: number; unattached?: boolean }) => {
      // days typed and not saved yet go with a switch
      const typed = validDays(days);
      saving.current = saving.current.then(async () => {
        const { enabled, days: savedDays, unattached } = saved.current!;
        const answer = await fetch('/media/cleanup', {
          method: 'PUT',
          body: JSON.stringify({
            enabled,
            days: typed || savedDays,
            unattached,
            ...change,
          }),
        })
          .then((response) => (response.ok ? response.json() : null))
          .catch(() => null);
        if (!answer) {
          setDays(String(savedDays));
          toaster.show(
            t('media_cleanup_save_failed', 'Could not save the media cleanup'),
            'warning'
          );
          return;
        }
        saved.current = answer;
        mutate(answer);
        // the total counts the unused uploads only while they are cleaned
        if (change.unattached !== undefined) {
          mutatePreview();
        }
        toaster.show(t('settings_updated', 'Settings updated'), 'success');
      });
    },
    [days, fetch, mutate, mutatePreview, toaster, t]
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

  if (!data) {
    return (
      <div className="my-[16px] mt-[16px] bg-sixth border-fifth border rounded-[4px] p-[24px]">
        {error ? (
          <div>
            {t(
              'media_cleanup_error',
              'The media cleanup could not be loaded. Try again in a few minutes.'
            )}
          </div>
        ) : (
          <div className="animate-pulse">{t('loading', 'Loading...')}</div>
        )}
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
              'Once a day, a file is deleted from the server and removed from the media library the days below after its last post was published or deleted, or after an edit took it out of its post. A file deleted from the media library goes too, the same number of days after its deletion. Files a scheduled, failed, draft or repeating post, a set or a signature uses are always kept.'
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
                  'If it ran now: {{files}} file(s), {{size}}',
                  {
                    files: formatCount(preview.count),
                    size: formatFileSize(preview.bytes),
                  }
                )
              : previewError
              ? t(
                  'media_cleanup_error',
                  'The media cleanup could not be loaded. Try again in a few minutes.'
                )
              : t('loading', 'Loading...')}
          </div>
        </div>
        <Input
          label=""
          name="days"
          type="number"
          disableForm={true}
          removeError={true}
          className="w-[120px] [&>input]:min-w-0"
          min={1}
          max={365}
          aria-label={t(
            'media_cleanup_days',
            'Days after a file is no longer needed'
          )}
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
              'Published posts: {{files}} file(s), {{size}}',
              {
                files: formatCount(preview.groups.published.count),
                size: formatFileSize(preview.groups.published.bytes),
              }
            )}
          </div>
          <div>
            {t(
              'media_cleanup_group_deleted',
              'Deleted posts: {{files}} file(s), {{size}}',
              {
                files: formatCount(preview.groups.deleted.count),
                size: formatFileSize(preview.groups.deleted.bytes),
              }
            )}
          </div>
          <div>
            {t(
              'media_cleanup_group_detached',
              'Taken out of a post: {{files}} file(s), {{size}}',
              {
                files: formatCount(preview.groups.detached.count),
                size: formatFileSize(preview.groups.detached.bytes),
              }
            )}
          </div>
          {!!preview.groups.removed && (
            <div>
              {t(
                'media_cleanup_group_removed',
                'Deleted from the media library: {{files}} file(s), {{size}}',
                {
                  files: formatCount(preview.groups.removed.count),
                  size: formatFileSize(preview.groups.removed.bytes),
                }
              )}
            </div>
          )}
          <div>
            {data.unattached
              ? t(
                  'media_cleanup_group_unattached',
                  'Never used in a post: {{files}} file(s), {{size}}',
                  {
                    files: formatCount(preview.groups.unattached.count),
                    size: formatFileSize(preview.groups.unattached.bytes),
                  }
                )
              : t(
                  'media_cleanup_group_unattached_off',
                  'Never used in a post, kept while the option above is off: {{files}} file(s), {{size}}',
                  {
                    files: formatCount(preview.groups.unattached.count),
                    size: formatFileSize(preview.groups.unattached.bytes),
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
                'Last run {{date}}: {{files}} file(s) deleted, {{size}} freed',
                {
                  interpolation: { escapeValue: false },
                  date: formatDate(data.lastRunAt),
                  files: formatCount(data.lastDeleted),
                  size: formatFileSize(data.lastFreedBytes),
                }
              )
            : t('media_cleanup_never_ran', 'It has not run yet')}
        </div>
        <div>
          {t('media_cleanup_total', 'Freed in total: {{size}}', {
            size: formatFileSize(data.totalFreedBytes),
          })}
        </div>
      </div>
    </div>
  );
};

export default MediaCleanupComponent;
