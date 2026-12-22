import { FC, useCallback } from 'react';
import useSWR from 'swr';
import i18next from 'i18next';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { getTimezone } from '@gitroom/frontend/components/layout/set.timezone';
import { formatMetric } from '@gitroom/frontend/components/platform-analytics/analytics.metric';

interface TimeGroup {
  value: number;
  posts: number;
  median: number;
}

interface BestTimesData {
  posts: number;
  missing: number;
  median: number;
  hours: TimeGroup[];
  weekdays: TimeGroup[];
}

const useBestTimes = (integrationId: string, timezone: string) => {
  const fetch = useFetch();
  const load = useCallback(async () => {
    const res = await fetch(
      `/analytics/${integrationId}/best-times?timezone=${encodeURIComponent(
        timezone
      )}`
    );
    if (!res.ok) {
      throw new Error(String(res.status));
    }
    return res.json();
  }, [integrationId, timezone]);

  return useSWR<BestTimesData>(
    `analytics-best-times-${integrationId}-${timezone}`,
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

// 0 is Sunday, like the 4th of January 1970
const weekday = (day: number) =>
  new Intl.DateTimeFormat(i18next.resolvedLanguage, {
    weekday: 'long',
    timeZone: 'UTC',
  }).format(new Date(Date.UTC(1970, 0, 4 + day)));

const hour = (value: number) => `${String(value).padStart(2, '0')}:00`;

const TimeGroups: FC<{
  title: string;
  groups: TimeGroup[];
  name: (value: number) => string;
}> = ({ title, groups, name }) => {
  const t = useT();
  const highest = Math.max(...groups.map((group) => group.median), 1);

  return (
    <div className="flex flex-col gap-[6px] min-w-0">
      <div className="text-[12px] font-[500] uppercase tracking-[0.04em] text-textItemBlur">
        {title}
      </div>
      {groups.length < 2 ? (
        <div className="text-[14px] text-textItemBlur">
          {t(
            'analytics_best_times_one',
            'To compare, publish at least three posts at each of two different times.'
          )}
        </div>
      ) : (
        groups.map((group) => (
          <div
            key={group.value}
            className="flex items-center gap-[12px] text-[14px]"
          >
            <div className="w-[90px] shrink-0 truncate">
              {name(group.value)}
            </div>
            <div className="flex-1 h-[8px] rounded-[4px] bg-newBgLineColor overflow-hidden">
              <div
                className="h-full rounded-[4px] bg-[#612bd3]"
                style={{ width: `${(group.median / highest) * 100}%` }}
              />
            </div>
            <div className="w-[60px] text-end tabular-nums">
              {formatMetric(group.median, {})}
            </div>
            <div className="w-[80px] text-end text-[13px] text-textItemBlur tabular-nums">
              {t('analytics_best_times_posts', '{{value}} posts', {
                value: group.posts,
              })}
            </div>
          </div>
        ))
      )}
    </div>
  );
};

// The views of the first day by the hour and the weekday the posts went out
export const BestTimes: FC<{ integrationId: string }> = ({ integrationId }) => {
  const t = useT();
  const { data, error, isLoading } = useBestTimes(integrationId, getTimezone());

  if (error) {
    return (
      <div className="flex flex-col gap-[12px] p-[16px] bg-newTableHeader border border-newTableBorder rounded-[12px] min-w-0">
        <div className="text-[15px] font-[600]">
          {t('analytics_best_times', 'When your posts do best')}
        </div>
        <div className="text-[14px] text-textItemBlur">
          {t(
            'analytics_best_times_error',
            "The best times couldn't be loaded. Try again in a few minutes."
          )}
        </div>
      </div>
    );
  }

  if (isLoading || !data?.posts) {
    return null;
  }

  return (
    <div className="flex flex-col gap-[12px] p-[16px] bg-newTableHeader border border-newTableBorder rounded-[12px] min-w-0">
      <div className="text-[15px] font-[600]">
        {t('analytics_best_times', 'When your posts do best')}
      </div>
      {data.missing > 0 ? (
        <div className="text-[14px] text-textItemBlur">
          {t(
            'analytics_best_times_missing',
            'Posts with the views of their first day: {{posts}}. The hours are compared after {{missing}} more.',
            { posts: data.posts, missing: data.missing }
          )}
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-[24px] mobile:grid-cols-1">
            <TimeGroups
              title={t('analytics_best_times_hours', 'Hour')}
              groups={data.hours}
              name={hour}
            />
            <TimeGroups
              title={t('analytics_best_times_weekdays', 'Weekday')}
              groups={data.weekdays}
              name={weekday}
            />
          </div>
          <div className="text-[13px] text-textItemBlur">
            {t(
              'analytics_best_times_note',
              'Median views of the first 24 hours of your last {{posts}} posts. The topic of a post matters as much as its time, take this as a hint.',
              { posts: data.posts }
            )}
          </div>
        </>
      )}
    </div>
  );
};
