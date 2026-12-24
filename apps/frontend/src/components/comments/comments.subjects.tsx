'use client';

import React, { FC, useCallback, useState } from 'react';
import useSWR from 'swr';
import { useLocalStorage } from '@mantine/hooks';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { useToaster } from '@gitroom/react/toaster/toaster';
import { Button } from '@gitroom/react/form/button';
import { DropdownArrowIcon } from '@gitroom/frontend/components/ui/icons';
import {
  useAiErrorText,
  useAiSettings,
} from '@gitroom/frontend/components/settings/ai-settings.component';
import { formatDate } from '@gitroom/frontend/components/platform-analytics/analytics.metric';

interface Subject {
  kind: 'wish' | 'question' | 'complaint' | 'idea';
  text: string;
  count: number;
  quotes: { text: string; url: string | null }[];
}

interface CommentSubjects {
  createdAt?: string;
  comments?: number;
  subjects?: Subject[];
}

const useCommentSubjects = () => {
  const fetch = useFetch();
  const load = useCallback(async () => {
    const res = await fetch('/comments/subjects');
    if (!res.ok) {
      throw new Error(String(res.status));
    }
    return res.json();
  }, []);

  return useSWR<CommentSubjects>('comments-subjects', load, {
    revalidateOnFocus: false,
    revalidateOnReconnect: false,
    shouldRetryOnError: false,
  });
};

const useSubjectsError = () => {
  const t = useT();
  const aiError = useAiErrorText();

  return useCallback(
    (code = '') => {
      switch (code) {
        case 'comments_too_few':
          return t(
            'comments_subjects_too_few',
            'There are fewer than five comments of viewers, too few to collect anything from.'
          );
        case 'comments_collecting':
          return t(
            'comments_subjects_running',
            'The comments are still being read. Open this page again in a minute to see the result.'
          );
        case 'comments_failed':
          return t(
            'comments_error',
            'The comments could not be loaded. Try again in a few minutes.'
          );
        default:
          return aiError(code);
      }
    },
    [t, aiError]
  );
};

export const CommentsSubjects: FC = () => {
  const t = useT();
  const fetch = useFetch();
  const toaster = useToaster();
  const errorText = useSubjectsError();
  const { data: ai, mutate: reloadAi } = useAiSettings();
  const { data, isLoading, error, mutate } = useCommentSubjects();
  const [collecting, setCollecting] = useState(false);
  const [closed, setClosed] = useLocalStorage({
    key: 'comments-subjects-closed',
    defaultValue: false,
  });

  const collect = useCallback(async () => {
    setCollecting(true);
    try {
      const response = await fetch('/comments/subjects', { method: 'POST' });
      const answer = await response.json().catch(() => ({}));
      if (!response.ok) {
        // the proxy gave up when the answer is not one of the server, the
        // comments are still being read
        const waiting = !answer.code && !answer.statusCode;
        toaster.show(
          errorText(waiting ? 'comments_collecting' : answer.code),
          'warning'
        );
        if (waiting) {
          mutate();
        }
        return;
      }
      mutate(answer, { revalidate: false });
      reloadAi();
    } catch {
      toaster.show(errorText(), 'warning');
    } finally {
      setCollecting(false);
    }
  }, [fetch, toaster, errorText, mutate, reloadAi]);

  // without a key the page itself says what one is good for
  if (!ai?.hasKey && !data?.createdAt) {
    return null;
  }

  const kinds: { kind: Subject['kind']; label: string }[] = [
    { kind: 'wish', label: t('comments_subjects_wishes', 'Wishes') },
    { kind: 'question', label: t('comments_subjects_questions', 'Questions') },
    {
      kind: 'complaint',
      label: t('comments_subjects_complaints', 'Complaints'),
    },
    { kind: 'idea', label: t('comments_subjects_ideas', 'Ideas for episodes') },
  ];
  const groups = kinds
    .map((group) => ({
      ...group,
      subjects: (data?.subjects || []).filter((p) => p.kind === group.kind),
    }))
    .filter((group) => group.subjects.length);

  return (
    <section className="flex flex-col rounded-[12px] border border-newTableBorder bg-newTableHeader min-w-0">
      <button
        type="button"
        aria-expanded={!closed}
        onClick={() => setClosed(!closed)}
        className="flex items-center gap-[12px] min-h-[48px] px-[16px] mobile:px-[12px] py-[10px] text-start"
      >
        <span className="flex-1 min-w-0 flex flex-wrap items-baseline gap-x-[12px]">
          <span className="text-[14px] font-[600]">
            {t('comments_subjects', 'What viewers want')}
          </span>
          {!!data?.createdAt && (
            <span className="text-[12px] text-textItemBlur">
              {t(
                'comments_subjects_from',
                'From {{count}} comments, {{date}}',
                {
                  count: data.comments,
                  date: formatDate(data.createdAt, {
                    dateStyle: 'medium',
                    timeStyle: 'short',
                  }),
                  interpolation: { escapeValue: false },
                }
              )}
            </span>
          )}
        </span>
        <DropdownArrowIcon rotated={!closed} className="shrink-0" />
      </button>
      {!closed && (
        <div className="flex flex-col gap-[16px] px-[16px] mobile:px-[12px] pb-[16px] min-w-0">
          {isLoading && (
            <div className="text-[14px] animate-pulse">
              {t('loading', 'Loading...')}
            </div>
          )}
          {!!error && !data && (
            <div role="alert" className="text-[14px]">
              {t(
                'comments_subjects_error',
                'What was collected last could not be loaded.'
              )}{' '}
              <button
                type="button"
                onClick={() => mutate()}
                className="underline"
              >
                {t('try_again', 'Try again')}
              </button>
            </div>
          )}
          {!!data && !data.createdAt && (
            <div className="text-[14px] text-textItemBlur">
              {t(
                'comments_subjects_description',
                'Claude reads the newest comments and collects the wishes, questions, complaints and ideas for episodes in them. Who wrote them is not sent.'
              )}
            </div>
          )}
          {!!data?.createdAt && !groups.length && (
            <div className="text-[14px] text-textItemBlur">
              {t(
                'comments_subjects_none',
                'The comments ask for nothing in particular.'
              )}
            </div>
          )}
          {groups.map((group) => (
            <div key={group.kind} className="flex flex-col gap-[10px] min-w-0">
              <h3 className="text-[12px] font-[600] text-textItemBlur">
                {group.label}
              </h3>
              <ul className="flex flex-col gap-[12px] min-w-0">
                {group.subjects.map((subject, index) => (
                  <li key={index} className="flex flex-col gap-[6px] min-w-0">
                    <div className="flex flex-wrap items-baseline gap-x-[8px] text-[14px]">
                      <span
                        dir="auto"
                        className="font-[500] [overflow-wrap:anywhere]"
                      >
                        {subject.text}
                      </span>
                      <span className="text-[12px] text-textItemBlur tabular-nums">
                        {t('comments_subjects_count', 'Comments: {{count}}', {
                          count: subject.count,
                        })}
                      </span>
                    </div>
                    <ul className="flex flex-col gap-[6px] ps-[12px] border-s-[2px] border-newTableBorder text-[13px] min-w-0">
                      {subject.quotes.map((quote, index) => (
                        <li key={index} className="[overflow-wrap:anywhere]">
                          <span dir="auto">{quote.text}</span>{' '}
                          {!!quote.url && (
                            <a
                              href={quote.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="underline whitespace-nowrap text-textItemBlur hover:text-newTextColor"
                            >
                              {t('comments_subjects_open', 'Open the comment')}
                            </a>
                          )}
                        </li>
                      ))}
                    </ul>
                  </li>
                ))}
              </ul>
            </div>
          ))}
          {!!ai?.hasKey && (
            <div className="flex items-center gap-[12px] mobile:flex-col mobile:items-stretch">
              <Button
                type="button"
                onClick={collect}
                disabled={collecting}
                loading={collecting}
              >
                {data?.createdAt
                  ? t('comments_subjects_again', 'Collect again')
                  : t('comments_subjects_collect', 'Collect what viewers want')}
              </Button>
              <div role="status" className="text-[12px] text-textItemBlur">
                {collecting
                  ? t(
                      'comments_subjects_collecting',
                      'Claude is reading the comments, this can take a minute.'
                    )
                  : t(
                      'comments_subjects_cost',
                      'Costs one request to Claude with your own API key.'
                    )}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
};
