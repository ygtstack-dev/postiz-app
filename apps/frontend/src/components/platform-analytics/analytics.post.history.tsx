import { FC, Fragment, useCallback } from 'react';
import useSWR from 'swr';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import {
  KeptMetric,
  formatMetric,
  useAgeLabel,
  useAnalyticsLabel,
} from '@gitroom/frontend/components/platform-analytics/analytics.metric';

interface KeptAge {
  hours: number;
  capturedAt: string;
  metrics: KeptMetric[];
}

const COLUMNS = 4;

export const usePostHistory = (postId: string) => {
  const fetch = useFetch();
  const load = useCallback(async () => {
    const res = await fetch(`/analytics/post/${postId}/history`);
    if (!res.ok) {
      throw new Error(String(res.status));
    }
    return res.json();
  }, [postId]);

  return useSWR<KeptAge[]>(`analytics-post-history-${postId}`, load, {
    shouldRetryOnError: false,
  });
};

// How the numbers of a post grew: what they were at every age that was kept
export const PostHistory: FC<{ postId: string }> = ({ postId }) => {
  const t = useT();
  const label = useAnalyticsLabel();
  const age = useAgeLabel();
  const { data, error } = usePostHistory(postId);
  const ages = Array.isArray(data) ? data : [];
  const columns = (ages[ages.length - 1]?.metrics || []).slice(0, COLUMNS);

  if (error) {
    return (
      <div className="flex flex-col gap-[14px]">
        <h3 className="text-[18px] font-[500]">
          {t('analytics_post_history', 'Growth since publishing')}
        </h3>
        <div className="text-[14px] text-textItemBlur">
          {t(
            'analytics_post_history_error',
            "The growth couldn't be loaded. Try again in a few minutes."
          )}
        </div>
      </div>
    );
  }

  if (!columns.length) {
    return null;
  }

  return (
    <div className="flex flex-col gap-[14px]">
      <h3 className="text-[18px] font-[500]">
        {t('analytics_post_history', 'Growth since publishing')}
      </h3>
      <div
        className="grid rounded-[12px] overflow-hidden border border-newTableBorder text-[14px]"
        style={{
          gridTemplateColumns: `minmax(0,1fr) repeat(${columns.length}, minmax(0,1fr))`,
        }}
      >
        <div className="bg-newTableHeader px-[12px] py-[8px] text-[12px] font-[500] uppercase text-textItemBlur">
          {t('analytics_age', 'Age')}
        </div>
        {columns.map((column) => (
          <div
            key={column.key || column.label}
            className="bg-newTableHeader px-[12px] py-[8px] text-[12px] font-[500] uppercase text-textItemBlur text-end truncate"
          >
            {label(column.label, column.key)}
          </div>
        ))}
        {ages.map((row) => (
          <Fragment key={row.hours}>
            <div className="px-[12px] py-[10px] border-t border-newTableBorder">
              {age(row.hours)}
            </div>
            {columns.map((column) => {
              const metric = row.metrics.find(
                (p) => (p.key || p.label) === (column.key || column.label)
              );
              return (
                <div
                  key={column.key || column.label}
                  className="px-[12px] py-[10px] border-t border-newTableBorder text-end tabular-nums"
                >
                  {metric ? formatMetric(metric.value, metric) : '-'}
                </div>
              );
            })}
          </Fragment>
        ))}
      </div>
    </div>
  );
};
