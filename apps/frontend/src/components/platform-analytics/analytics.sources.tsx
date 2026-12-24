import { FC, useCallback } from 'react';
import useSWR from 'swr';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import {
  formatMetric,
  formatShare,
  useAnalyticsLabel,
} from '@gitroom/frontend/components/platform-analytics/analytics.metric';

interface ViewerSourcesData {
  days: number;
  sources: {
    label: string;
    views: number;
    minutesWatched: number;
    share: number;
  }[];
  searches: { text: string; views: number }[] | null;
}

const SOURCES = 8;
const SEARCHES = 10;

const useViewerSources = (integrationId: string) => {
  const fetch = useFetch();
  const load = useCallback(async () => {
    const res = await fetch(`/analytics/${integrationId}/sources`);
    if (!res.ok) {
      throw new Error(String(res.status));
    }
    return res.json();
  }, [integrationId]);

  return useSWR<ViewerSourcesData>(`analytics-sources-${integrationId}`, load, {
    revalidateOnFocus: false,
    revalidateOnReconnect: false,
    refreshWhenHidden: false,
    refreshWhenOffline: false,
    shouldRetryOnError: false,
  });
};

// What led the viewers to the videos of a channel, and the words they searched
export const ViewerSources: FC<{ integrationId: string }> = ({
  integrationId,
}) => {
  const t = useT();
  const label = useAnalyticsLabel();
  const { data, error, isLoading } = useViewerSources(integrationId);
  const sources = (data?.sources || []).slice(0, SOURCES);
  const searches = data?.searches?.slice(0, SEARCHES);
  const highest = sources[0]?.share || 1;

  return (
    <div className="flex flex-col gap-[12px] p-[16px] bg-newTableHeader border border-newTableBorder rounded-[12px] min-w-0">
      <div className="flex items-baseline justify-between gap-[12px]">
        <div className="text-[15px] font-[600]">
          {t('analytics_sources', 'How viewers find you')}
        </div>
        {!!sources.length && (
          <div className="text-[13px] text-textItemBlur">
            {t('analytics_countries_days', 'Last {{value}} days', {
              value: data!.days,
            })}
          </div>
        )}
      </div>
      {isLoading ? (
        [0, 1, 2].map((row) => (
          <div
            key={row}
            className="h-[32px] rounded-[6px] bg-newBgLineColor animate-pulse"
          />
        ))
      ) : error ? (
        <div className="text-[14px] text-textItemBlur">
          {t(
            'analytics_sources_error',
            "This couldn't be loaded. Try again in a few minutes."
          )}
        </div>
      ) : !sources.length ? (
        <div className="text-[14px] text-textItemBlur">
          {t(
            'analytics_sources_empty',
            'There are no views in the last {{value}} days.',
            { value: data?.days }
          )}
        </div>
      ) : (
        <>
          <div className="flex flex-col gap-[4px]">
            {sources.map((row) => (
              <div
                key={row.label}
                className="relative flex items-center gap-[12px] min-h-[32px] px-[10px] text-[14px] mobile:flex-wrap mobile:gap-y-0 mobile:py-[6px]"
              >
                <div
                  className="absolute inset-y-0 start-0 rounded-[6px] bg-[#612bd3]/15"
                  style={{
                    width: `${Math.max((row.share / highest) * 100, 2)}%`,
                  }}
                />
                <div className="relative flex-1 min-w-0 truncate">
                  {label(row.label)}
                </div>
                <div className="relative text-[13px] text-textItemBlur tabular-nums mobile:order-last mobile:w-full">
                  {t(
                    'analytics_sources_watched',
                    '{{views}} views, {{minutes}} min',
                    {
                      views: formatMetric(row.views, {}),
                      minutes: formatMetric(row.minutesWatched, {}),
                    }
                  )}
                </div>
                <div className="relative w-[52px] text-end tabular-nums">
                  {formatShare(row.share, row.share < 0.1 ? 1 : 0)}
                </div>
              </div>
            ))}
          </div>
          <div className="flex flex-col gap-[8px] pt-[12px] border-t border-newTableBorder text-[14px]">
            <div className="text-[12px] font-[500] uppercase tracking-[0.04em] text-textItemBlur">
              {t('analytics_sources_searches', 'What they searched for')}
            </div>
            {searches?.length ? (
              <>
                {searches.map((row) => (
                  <div
                    key={row.text}
                    className="flex items-baseline justify-between gap-[12px]"
                  >
                    <div
                      dir="auto"
                      className="min-w-0 [overflow-wrap:anywhere]"
                    >
                      {row.text}
                    </div>
                    <div className="tabular-nums whitespace-nowrap">
                      {t('analytics_countries_views', '{{value}} views', {
                        value: formatMetric(row.views, {}),
                      })}
                    </div>
                  </div>
                ))}
                <div className="text-[13px] text-textItemBlur">
                  {t(
                    'analytics_sources_note',
                    'Words that bring viewers belong in the titles and tags of the next videos about the same subject.'
                  )}
                </div>
              </>
            ) : (
              <div className="text-textItemBlur">
                {searches
                  ? t(
                      'analytics_sources_no_searches',
                      'The platform names no search words. It leaves them out while only a few viewers come from the search.'
                    )
                  : t(
                      'analytics_sources_searches_error',
                      "The search words couldn't be loaded. Try again in a few minutes."
                    )}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
};
