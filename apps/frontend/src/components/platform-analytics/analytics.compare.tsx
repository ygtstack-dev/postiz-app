import { FC, useCallback, useMemo, useState } from 'react';
import useSWR from 'swr';
import clsx from 'clsx';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { Select } from '@gitroom/react/form/select';
import { CurveChart } from '@gitroom/frontend/components/platform-analytics/analytics.chart';
import {
  AgePicker,
  KeptMetric,
  formatDate,
  formatMetric,
  formatPosition,
  formatShare,
  keptColumns,
  keptName,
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
    // the platform is late with some of the numbers
    waiting: boolean;
    metrics: KeptMetric[];
  }>;
  retention: {
    median: Curve;
    posts: Array<{
      id: string;
      content: string;
      publishDate: string;
      seconds?: number;
      curve: Curve;
    }>;
  };
}

type Curve = Array<{ position: number; value: number }>;

const COLUMNS = 5;
// every video loses viewers at its start and its end, a leak is in between
const START = 0.05;
const END = 0.95;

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

// Where the viewers of a video leave, next to the median of the channel
const Retention: FC<{ retention: Comparison['retention'] }> = ({
  retention,
}) => {
  const t = useT();
  const [selected, setSelected] = useState('');
  const post =
    retention.posts.find((p) => p.id === selected) || retention.posts[0];

  const metric = useMemo(
    () => ({
      key: 'audience_retention',
      label: 'Audience Retention',
      ratio: true,
      data: [],
      curve: post.curve,
      curveSeconds: post.seconds,
    }),
    [post]
  );
  const compare = useMemo(
    () =>
      retention.posts.length > 1
        ? {
            label: t('analytics_compare_median', 'Median of these posts'),
            curve: retention.median,
          }
        : undefined,
    [retention, t]
  );
  const drop = useMemo(
    () =>
      post.curve
        .map((point, index) => ({
          from: post.curve[index - 1],
          to: point,
        }))
        .filter(
          ({ from, to }) =>
            from?.position >= START &&
            to.position <= END &&
            from.value - to.value >= 0.01
        )
        .sort(
          (a, b) => b.from.value - b.to.value - (a.from.value - a.to.value)
        )[0],
    [post]
  );

  return (
    <div className="flex flex-col gap-[12px] pt-[12px] mt-[4px] border-t border-newTableBorder">
      <div className="flex items-center justify-between gap-[12px] mobile:flex-col mobile:items-stretch">
        <div className="text-[15px] font-[600]">
          {t('analytics_retention', 'Where viewers leave')}
        </div>
        <div className="w-[320px] mobile:w-auto">
          <Select
            label=""
            name="retention"
            aria-label={t('post', 'Post')}
            disableForm={true}
            hideErrors={true}
            value={post.id}
            onChange={(e) => setSelected(e.target.value)}
          >
            {retention.posts.map((option) => (
              <option key={option.id} value={option.id}>
                {`${formatDate(option.publishDate)} - ${option.content || '-'}`}
              </option>
            ))}
          </Select>
        </div>
      </div>
      <CurveChart metric={metric} compare={compare} className="h-[220px]" />
      {drop && (
        <div className="text-[13px] text-textItemBlur">
          {t(
            'analytics_retention_drop',
            'The biggest drop after the start is at {{position}}: from {{from}} to {{to}}.',
            {
              position: formatPosition(drop.to.position, post.seconds),
              from: formatShare(drop.from.value),
              to: formatShare(drop.to.value),
            }
          )}
        </div>
      )}
    </div>
  );
};

// The posts of the channel at the same age, so a new one is compared fairly
// with an old one
export const ComparePosts: FC<{ integrationId: string }> = ({
  integrationId,
}) => {
  const t = useT();
  const label = useAnalyticsLabel();
  const [hours, setHours] = useState(24);
  const { data, error, isLoading } = useComparison(integrationId, hours);
  const posts = data?.posts || [];
  const columns = keptColumns(data?.medians || [], COLUMNS);

  return (
    <div className="flex flex-col gap-[8px] p-[16px] bg-newTableHeader border border-newTableBorder rounded-[12px] min-w-0">
      <div className="flex items-center justify-between gap-[12px] pb-[4px] mobile:flex-col mobile:items-start">
        <div className="text-[15px] font-[600]">
          {t('analytics_compare', 'Posts at the same age')}
        </div>
        <AgePicker hours={hours} onChange={setHours} />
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
          <div className="flex items-center gap-[12px] px-[8px] text-[12px] font-[500] uppercase tracking-[0.04em] text-textItemBlur tablet:hidden">
            <div className="w-[110px] shrink-0">{t('date', 'Date')}</div>
            <div className="flex-1 min-w-0">{t('post', 'Post')}</div>
            <div className="flex items-center gap-[12px]">
              {columns.map((column) => (
                <div
                  key={keptName(column)}
                  className="w-[92px] first:w-[110px] text-end leading-[14px] break-words"
                >
                  {label(column.label, column.key)}
                </div>
              ))}
            </div>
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
                'flex items-center gap-[12px] p-[8px] min-w-0 rounded-[8px] tablet:flex-col tablet:items-stretch tablet:gap-[4px]',
                post.publishDate ? 'hover:bg-boxHover' : 'font-[600]'
              )}
            >
              <div className="w-[110px] shrink-0 text-[13px] text-textItemBlur tablet:w-auto">
                {post.publishDate ? formatDate(post.publishDate) : ''}
              </div>
              <div
                className="flex-1 min-w-0 text-[14px] truncate"
                title={post.content}
              >
                {post.content || '-'}
              </div>
              <div className="flex items-center gap-[12px] tablet:flex-wrap tablet:gap-x-[16px]">
                {columns.map((column) => {
                  const metric = post.metrics.find(
                    (p) => keptName(p) === keptName(column)
                  );
                  return (
                    <div
                      key={keptName(column)}
                      className={clsx(
                        'w-[92px] first:w-[110px] text-end text-[14px] tabular-nums tablet:w-auto tablet:first:w-auto tablet:text-start',
                        metric &&
                          post.publishDate &&
                          metric.value > column.value &&
                          'text-newIncrease'
                      )}
                    >
                      <span className="sr-only tablet:not-sr-only text-textItemBlur">
                        {label(column.label, column.key)}{' '}
                      </span>
                      {metric ? formatMetric(metric.value, metric) : '-'}
                    </div>
                  );
                })}
              </div>
            </a>
          ))}
          {posts.some((post) => post.waiting) && (
            <div className="px-[8px] text-[13px] text-textItemBlur">
              {t(
                'analytics_waiting',
                'Some numbers of the newest posts are missing: the platform gives them a few days later and they are added by themselves.'
              )}
            </div>
          )}
          {!!data?.retention?.posts?.length && (
            <Retention retention={data.retention} />
          )}
        </>
      )}
    </div>
  );
};
