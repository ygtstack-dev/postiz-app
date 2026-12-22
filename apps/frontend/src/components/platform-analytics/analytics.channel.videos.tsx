import { FC, useCallback } from 'react';
import useSWR from 'swr';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import {
  formatDate,
  formatMetric,
  useAnalyticsLabel,
} from '@gitroom/frontend/components/platform-analytics/analytics.metric';

interface ChannelVideo {
  id: string;
  title: string;
  create_time: string | null;
  share_url: string | null;
  view_count: number | null;
  like_count: number | null;
  comment_count: number | null;
  share_count: number | null;
}

const COUNTS = [
  { key: 'views', label: 'Views', field: 'view_count' },
  { key: 'likes', label: 'Likes', field: 'like_count' },
  { key: 'comments', label: 'Comments', field: 'comment_count' },
  { key: 'shares', label: 'Shares', field: 'share_count' },
] as const;

const useChannelVideos = (integrationId: string, days: number) => {
  const fetch = useFetch();
  const load = useCallback(async () => {
    const res = await fetch(`/analytics/${integrationId}/videos?days=${days}`);
    if (!res.ok) {
      throw new Error(String(res.status));
    }
    return res.json();
  }, [integrationId, days]);

  return useSWR<ChannelVideo[]>(
    `analytics-videos-${integrationId}-${days}`,
    load,
    {
      revalidateOnFocus: false,
      revalidateOnReconnect: false,
      revalidateIfStale: false,
      refreshWhenHidden: false,
      refreshWhenOffline: false,
      shouldRetryOnError: false,
    }
  );
};

// The videos of the period as the platform lists them, published from Postiz
// or not, newest first
export const ChannelVideos: FC<{ integrationId: string; date: number }> = ({
  integrationId,
  date,
}) => {
  const t = useT();
  const label = useAnalyticsLabel();
  const { data, error, isLoading } = useChannelVideos(integrationId, date);
  const videos = Array.isArray(data) ? data : [];

  return (
    <div className="flex flex-col gap-[8px] p-[16px] bg-newTableHeader border border-newTableBorder rounded-[12px] min-w-0">
      <div className="text-[15px] font-[600] pb-[4px]">
        {t('analytics_channel_videos', 'Videos on the channel')}
      </div>
      {isLoading ? (
        [0, 1, 2].map((row) => (
          <div
            key={row}
            className="h-[40px] rounded-[8px] bg-newBgLineColor animate-pulse"
          />
        ))
      ) : error ? (
        <div className="px-[8px] text-[14px] text-textItemBlur">
          {t(
            'analytics_channel_videos_error',
            "The videos couldn't be loaded. Try again in a few minutes."
          )}
        </div>
      ) : !videos.length ? (
        <div className="px-[8px] text-[14px] text-textItemBlur">
          {t(
            'analytics_channel_videos_empty',
            'No videos were published on the channel in this period.'
          )}
        </div>
      ) : (
        <>
          <div className="flex items-center gap-[12px] px-[8px] text-[12px] font-[500] uppercase tracking-[0.04em] text-textItemBlur mobile:hidden">
            <div className="w-[110px] shrink-0">{t('date', 'Date')}</div>
            <div className="flex-1 min-w-0">{t('title', 'Title')}</div>
            <div className="flex items-center gap-[12px]">
              {COUNTS.map((count) => (
                <div
                  key={count.key}
                  className="w-[90px] first:w-[110px] text-end truncate"
                >
                  {label(count.label, count.key)}
                </div>
              ))}
            </div>
            <div className="w-[60px] text-end">{t('link', 'Link')}</div>
          </div>
          {videos.map((video) => (
            <div
              key={video.id}
              className="flex items-center gap-[12px] p-[8px] min-w-0 rounded-[8px] hover:bg-boxHover mobile:flex-col mobile:items-stretch mobile:gap-[4px]"
            >
              <div className="w-[110px] shrink-0 text-[13px] text-textItemBlur mobile:w-auto">
                {video.create_time ? formatDate(video.create_time) : '-'}
              </div>
              <div
                className="flex-1 min-w-0 text-[14px] truncate"
                title={video.title}
              >
                {video.title || '-'}
              </div>
              <div className="flex items-center gap-[12px] mobile:flex-wrap mobile:gap-x-[16px]">
                {COUNTS.map((count) => {
                  const value = video[count.field];
                  return (
                    <div
                      key={count.key}
                      className="w-[90px] first:w-[110px] text-end text-[14px] tabular-nums mobile:w-auto mobile:first:w-auto mobile:text-start"
                    >
                      <span className="hidden mobile:inline text-textItemBlur">
                        {label(count.label, count.key)}{' '}
                      </span>
                      {value === null ? '-' : formatMetric(value, {}, false)}
                    </div>
                  );
                })}
                <div className="w-[60px] text-end text-[14px] mobile:w-auto">
                  {video.share_url ? (
                    <a
                      href={video.share_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={`${t(
                        'analytics_channel_videos_open',
                        'Open'
                      )}: ${video.title}`}
                      className="underline hover:opacity-70"
                    >
                      {t('analytics_channel_videos_open', 'Open')}
                    </a>
                  ) : (
                    '-'
                  )}
                </div>
              </div>
            </div>
          ))}
        </>
      )}
    </div>
  );
};
