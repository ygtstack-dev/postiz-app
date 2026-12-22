import { FC, Fragment, useCallback, useState } from 'react';
import useSWR from 'swr';
import clsx from 'clsx';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { PlatformIcon } from '@gitroom/frontend/components/ui/platform.icon.component';
import {
  AgePicker,
  KeptMetric,
  formatDate,
  formatMetric,
  useAnalyticsLabel,
} from '@gitroom/frontend/components/platform-analytics/analytics.metric';

interface Episode {
  id: string;
  title: string;
  publishDate: string;
  // its views next to what is usual for the same channels, 1 is usual
  score: number | null;
  totals: Record<'views' | 'likes' | 'comments' | 'shares', number | null>;
  channels: Array<{
    postId: string;
    integration: {
      id: string;
      name: string;
      picture?: string;
      providerIdentifier: string;
    };
    releaseURL?: string;
    views: number | null;
    score: number | null;
    metrics: KeptMetric[];
  }>;
}

const TOTALS = [
  { key: 'views', label: 'Views', width: 'w-[110px]' },
  { key: 'likes', label: 'Likes', width: 'w-[92px]' },
  { key: 'comments', label: 'Comments', width: 'w-[92px]' },
  { key: 'shares', label: 'Shares', width: 'w-[92px]' },
] as const;

const useScorecard = (hours: number) => {
  const fetch = useFetch();
  const load = useCallback(async () => {
    const res = await fetch(`/analytics/scorecard?hours=${hours}`);
    if (!res.ok) {
      throw new Error(String(res.status));
    }
    return res.json();
  }, [hours]);

  return useSWR<{ episodes: Episode[] }>(`analytics-scorecard-${hours}`, load, {
    revalidateOnFocus: false,
    revalidateOnReconnect: false,
    revalidateIfStale: false,
    refreshWhenHidden: false,
    refreshWhenOffline: false,
    shouldRetryOnError: false,
  });
};

const count = (value: number | null) =>
  value === null ? '-' : formatMetric(value, {});

const Score: FC<{ score: number | null }> = ({ score }) => {
  if (score === null) {
    return <>-</>;
  }

  return (
    <span
      className={clsx(
        'px-[6px] rounded-[6px] font-[600] whitespace-nowrap',
        score >= 1.2
          ? 'text-newIncrease bg-[#32d583]/10'
          : score <= 0.8
          ? 'text-newDecrease bg-[#f97066]/10'
          : 'bg-boxHover'
      )}
    >
      {formatMetric(score, {}, false)}x
    </span>
  );
};

// The latest posts over all the channels: a post made for several channels
// is one row that opens to its channels
export const Scorecard: FC = () => {
  const t = useT();
  const label = useAnalyticsLabel();
  const [hours, setHours] = useState(168);
  const [open, setOpen] = useState('');
  const { data, error, isLoading } = useScorecard(hours);
  const episodes = data?.episodes || [];

  return (
    <div className="flex flex-col gap-[8px] p-[16px] bg-newTableHeader border border-newTableBorder rounded-[12px] min-w-0">
      <div className="flex items-center justify-between gap-[12px] pb-[4px] mobile:flex-col mobile:items-start">
        <div className="text-[15px] font-[600]">
          {t('analytics_scorecard', 'Posts over all channels')}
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
      ) : !episodes.length ? (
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
            <div className="w-[92px] text-end truncate">
              {t('analytics_score', 'Score')}
            </div>
            {TOTALS.map((total) => (
              <div key={total.key} className={clsx(total.width, 'text-end')}>
                {label(total.label, total.key)}
              </div>
            ))}
          </div>
          {episodes.map((episode) => (
            <Fragment key={episode.id}>
              <button
                type="button"
                aria-expanded={open === episode.id}
                onClick={() => setOpen(open === episode.id ? '' : episode.id)}
                className={clsx(
                  'flex items-center gap-[12px] p-[8px] min-w-0 rounded-[8px] text-start hover:bg-boxHover focus-visible:bg-boxHover tablet:flex-col tablet:items-stretch tablet:gap-[4px]',
                  open === episode.id && 'bg-boxHover'
                )}
              >
                <div className="w-[110px] shrink-0 text-[13px] text-textItemBlur tablet:w-auto">
                  {formatDate(episode.publishDate)}
                </div>
                <div
                  className="flex-1 min-w-0 text-[14px] truncate"
                  title={episode.title}
                >
                  {episode.title || '-'}
                </div>
                <div className="flex items-center gap-[12px] text-[14px] tabular-nums tablet:flex-wrap tablet:gap-x-[16px]">
                  <div className="w-[92px] text-end tablet:w-auto tablet:text-start">
                    <span className="sr-only tablet:not-sr-only text-textItemBlur">
                      {t('analytics_score', 'Score')}{' '}
                    </span>
                    <Score score={episode.score} />
                  </div>
                  {TOTALS.map((total) => (
                    <div
                      key={total.key}
                      className={clsx(
                        total.width,
                        'text-end tablet:w-auto tablet:text-start'
                      )}
                    >
                      <span className="sr-only tablet:not-sr-only text-textItemBlur">
                        {label(total.label, total.key)}{' '}
                      </span>
                      {count(episode.totals[total.key])}
                    </div>
                  ))}
                </div>
              </button>
              {open === episode.id &&
                episode.channels.map((channel) => (
                  <a
                    key={channel.postId}
                    href={channel.releaseURL || undefined}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-center gap-[12px] ps-[24px] pe-[8px] py-[6px] min-w-0 rounded-[8px] text-[14px] hover:bg-boxHover"
                  >
                    <PlatformIcon
                      identifier={channel.integration.providerIdentifier}
                      size={18}
                      iconClassName="rounded-[4px]"
                    />
                    <div className="flex-1 min-w-0 truncate">
                      {channel.integration.name}
                    </div>
                    <div className="tabular-nums">
                      <span className="sr-only">
                        {t('analytics_score', 'Score')}{' '}
                      </span>
                      <Score score={channel.score} />
                    </div>
                    <div className="tabular-nums">
                      <span className="text-textItemBlur">
                        {label('Views', 'views')}{' '}
                      </span>
                      {count(channel.views)}
                    </div>
                  </a>
                ))}
            </Fragment>
          ))}
          <div className="px-[8px] text-[13px] text-textItemBlur">
            {t(
              'analytics_score_note',
              'The score compares the views with the median of the same channels: 1x is a usual post, 2x has twice as many views. A channel counts once it has three posts at this age.'
            )}
          </div>
        </>
      )}
    </div>
  );
};
