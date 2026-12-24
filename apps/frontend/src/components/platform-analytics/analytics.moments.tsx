import { FC, ReactNode, useCallback } from 'react';
import useSWR from 'swr';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import {
  formatPosition,
  formatShare,
  useAgeLabel,
} from '@gitroom/frontend/components/platform-analytics/analytics.metric';

interface Moment {
  // seconds of the video
  from: number;
  to: number;
  // of everyone who started the video, 0-1
  lost: number;
  // null while there are too few other videos to know it
  usual: number | null;
  text: string;
  url: string | null;
}

interface PostMomentsData {
  missing: 'not_supported' | 'waiting' | 'no_curve' | null;
  hours: number | null;
  captions: 'found' | 'none' | 'failed' | null;
  moments: Moment[];
}

export const usePostMoments = (postId: string) => {
  const fetch = useFetch();
  const load = useCallback(async () => {
    const res = await fetch(`/analytics/post/${postId}/moments`);
    if (!res.ok) {
      throw new Error(String(res.status));
    }
    return res.json();
  }, [postId]);

  return useSWR<PostMomentsData>(`analytics-post-moments-${postId}`, load, {
    revalidateOnFocus: false,
    revalidateOnReconnect: false,
    // a curve that was still to come or captions that failed are asked for again
    // when the window opens later
    dedupingInterval: 60 * 1000,
    shouldRetryOnError: false,
  });
};

const second = (value: number) => formatPosition(value, 1);

const Hint: FC<{ children: ReactNode }> = ({ children }) => (
  <div className="text-[14px] text-textItemBlur">{children}</div>
);

// The moments of a video where more viewers left than usual, with what was
// said there
export const PostMoments: FC<{ postId: string }> = ({ postId }) => {
  const t = useT();
  const age = useAgeLabel();
  const { data, error, isLoading } = usePostMoments(postId);
  const moments = data?.moments || [];

  if (data?.missing === 'not_supported') {
    return null;
  }

  return (
    <div className="flex flex-col gap-[14px]">
      <h3 className="text-[18px] font-[500]">
        {t('analytics_moments', 'Where viewers left')}
      </h3>
      {isLoading ? (
        <div className="flex flex-col gap-[8px]">
          {[0, 1, 2].map((row) => (
            <div
              key={row}
              className="h-[40px] rounded-[8px] bg-newBgLineColor animate-pulse"
            />
          ))}
        </div>
      ) : error || !data ? (
        <Hint>
          {t(
            'analytics_moments_error',
            "The moments couldn't be loaded. Try again in a few minutes."
          )}
        </Hint>
      ) : data.missing === 'waiting' ? (
        <Hint>
          {t(
            'analytics_moments_waiting',
            'The platform is a few days late with the curve of the viewers. The moments appear here as soon as it is there.'
          )}
        </Hint>
      ) : data.missing ? (
        <Hint>
          {t(
            'analytics_moments_no_curve',
            'The platform gave no curve of the viewers for this video. Videos with few views often have none.'
          )}
        </Hint>
      ) : !moments.length ? (
        <Hint>
          {t(
            'analytics_moments_empty',
            'No single moment stands out where clearly more viewers left.'
          )}
        </Hint>
      ) : (
        <>
          <div className="flex flex-col rounded-[12px] overflow-hidden border border-newTableBorder text-[14px]">
            {moments.map((moment) => {
              const from = second(Math.floor(moment.from));
              const time = `${from} - ${second(Math.ceil(moment.to))}`;
              return (
                <div
                  key={moment.from}
                  className="flex gap-[12px] px-[12px] py-[10px] border-t border-newTableBorder first:border-t-0 mobile:flex-col mobile:gap-[4px]"
                >
                  <div className="w-[130px] shrink-0 tabular-nums mobile:w-auto">
                    {moment.url ? (
                      <a
                        href={moment.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label={t(
                          'analytics_moments_open',
                          'Watch the video from {{value}}',
                          { value: from }
                        )}
                        className="underline hover:opacity-70"
                      >
                        {time}
                      </a>
                    ) : (
                      time
                    )}
                  </div>
                  <div className="w-[120px] shrink-0 tabular-nums mobile:w-auto mobile:flex mobile:gap-[8px]">
                    <div className="font-[600]">
                      {t('analytics_moments_lost', '{{value}} left', {
                        value: formatShare(moment.lost),
                      })}
                    </div>
                    {moment.usual !== null && (
                      <div className="text-textItemBlur">
                        {t('analytics_moments_usual', 'usually {{value}}', {
                          value: formatShare(moment.usual),
                        })}
                      </div>
                    )}
                  </div>
                  {data.captions === 'found' && (
                    <div className="flex-1 min-w-0 break-words">
                      {moment.text || (
                        <span className="text-textItemBlur">
                          {t(
                            'analytics_moments_silent',
                            'The captions have nothing here.'
                          )}
                        </span>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          <div className="flex flex-col gap-[4px] text-[13px] text-textItemBlur">
            <div>
              {t(
                'analytics_moments_note',
                'Shares of everyone who started the video, {{age}} after it was published.',
                { age: age(data.hours!) }
              )}
            </div>
            {moments[0].usual === null && (
              <div>
                {t(
                  'analytics_moments_no_usual',
                  'What is usual on the channel is known once three other videos have a curve at this age. Until then the start and the end of the video are left out, every video loses viewers there.'
                )}
              </div>
            )}
            {data.captions === 'none' && (
              <div>
                {t(
                  'analytics_moments_no_captions',
                  'No captions were added to the video in its language (automatic ones do not count), so what was said is not shown.'
                )}
              </div>
            )}
            {data.captions === 'failed' && (
              <div>
                {t(
                  'analytics_moments_captions_failed',
                  "The captions couldn't be read this time, so what was said is not shown."
                )}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
};
