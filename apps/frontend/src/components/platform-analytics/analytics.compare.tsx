import { FC, useCallback, useState } from 'react';
import useSWR from 'swr';
import clsx from 'clsx';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import {
  KeptMetric,
  formatDate,
  formatMetric,
  useAgeLabel,
  useAnalyticsLabel,
} from '@gitroom/frontend/components/platform-analytics/analytics.metric';

interface Comparison {
  hours: number;
  medians: KeptMetric[];
  posts: Array<{
    id: string;
    content: string;
    publishDate: string;
    releaseURL?: string;
    metrics: KeptMetric[];
  }>;
}

// metricHours of the server, its file needs reflect-metadata to load
const AGES = [6, 24, 72, 168, 672];
const COLUMNS = 4;

const useComparison = (integrationId: string, hours: number) => {
  const fetch = useFetch();
  const load = useCallback(async () => {
    const res = await fetch(
      `/analytics/${integrationId}/compare?hours=${hours}`
    );
    if (!res.ok) {
      throw new Error(String(res.status));
    }
    return res.json();
  }, [integrationId, hours]);

  return useSWR<Comparison>(
    `analytics-compare-${integrationId}-${hours}`,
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

const name = (metric: KeptMetric) => metric.key || metric.label;

// The posts of the channel at the same age, so a new one is compared fairly
// with an old one
export const ComparePosts: FC<{ integrationId: string }> = ({
  integrationId,
}) => {
  const t = useT();
  const label = useAnalyticsLabel();
  const age = useAgeLabel();
  const [hours, setHours] = useState(24);
  const { data, error, isLoading } = useComparison(integrationId, hours);
  const posts = data?.posts || [];
  const columns = (data?.medians || []).slice(0, COLUMNS);

  return (
    <div className="flex flex-col gap-[8px] p-[16px] bg-newTableHeader border border-newTableBorder rounded-[12px] min-w-0">
      <div className="flex items-center justify-between gap-[12px] pb-[4px] mobile:flex-col mobile:items-start">
        <div className="text-[15px] font-[600]">
          {t('analytics_compare', 'Posts at the same age')}
        </div>
        <div className="flex flex-wrap gap-[4px]">
          {AGES.map((option) => (
            <button
              type="button"
              key={option}
              aria-pressed={option === hours}
              onClick={() => setHours(option)}
              className={clsx(
                'px-[10px] py-[4px] rounded-[6px] text-[13px] hover:bg-boxHover',
                option === hours
                  ? 'bg-boxHover text-newTextColor font-[600]'
                  : 'text-textItemBlur'
              )}
            >
              {age(option)}
            </button>
          ))}
        </div>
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
            'analytics_compare_error',
            "The posts couldn't be compared. Try again in a few minutes."
          )}
        </div>
      ) : !posts.length ? (
        <div className="px-[8px] text-[14px] text-textItemBlur">
          {t(
            'analytics_compare_empty',
            'No post has numbers at this age yet. They are kept by themselves when a post gets this old, posts published long ago have none.'
          )}
        </div>
      ) : (
        <>
          <div className="flex items-center gap-[12px] px-[8px] text-[12px] font-[500] uppercase tracking-[0.04em] text-textItemBlur mobile:hidden">
            <div className="w-[110px] shrink-0">{t('date', 'Date')}</div>
            <div className="flex-1 min-w-0">{t('post', 'Post')}</div>
            {columns.map((column) => (
              <div key={name(column)} className="w-[110px] text-end truncate">
                {label(column.label, column.key)}
              </div>
            ))}
          </div>
          {[
            {
              id: 'median',
              content: t('analytics_compare_median', 'Median of these posts'),
              publishDate: '',
              releaseURL: undefined,
              metrics: columns,
            },
            ...posts,
          ].map((post) => (
            <a
              key={post.id}
              href={post.releaseURL || undefined}
              target="_blank"
              rel="noopener noreferrer"
              className={clsx(
                'flex items-center gap-[12px] p-[8px] min-w-0 rounded-[8px] mobile:flex-col mobile:items-stretch mobile:gap-[4px]',
                post.publishDate ? 'hover:bg-boxHover' : 'font-[600]'
              )}
            >
              <div className="w-[110px] shrink-0 text-[13px] text-textItemBlur mobile:w-auto">
                {post.publishDate ? formatDate(post.publishDate) : ''}
              </div>
              <div
                className="flex-1 min-w-0 text-[14px] truncate"
                title={post.content}
              >
                {post.content || '-'}
              </div>
              <div className="flex items-center gap-[12px] mobile:flex-wrap mobile:gap-x-[16px]">
                {columns.map((column) => {
                  const metric = post.metrics.find(
                    (p) => name(p) === name(column)
                  );
                  return (
                    <div
                      key={name(column)}
                      className={clsx(
                        'w-[110px] text-end text-[14px] tabular-nums mobile:w-auto mobile:text-start',
                        metric &&
                          post.publishDate &&
                          metric.value > column.value &&
                          'text-[#067647] dark:text-[#32d583]'
                      )}
                    >
                      <span className="hidden mobile:inline text-textItemBlur">
                        {label(column.label, column.key)}{' '}
                      </span>
                      {metric ? formatMetric(metric.value, metric) : '-'}
                    </div>
                  );
                })}
              </div>
            </a>
          ))}
        </>
      )}
    </div>
  );
};
