'use client';

import React, { FC, useCallback, useMemo, useState } from 'react';
import useSWR from 'swr';
import clsx from 'clsx';
import Link from 'next/link';
import { useLocalStorage } from '@mantine/hooks';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { useToaster } from '@gitroom/react/toaster/toaster';
import ImageWithFallback from '@gitroom/react/helpers/image.with.fallback';
import { Button } from '@gitroom/react/form/button';
import { deleteDialog } from '@gitroom/react/helpers/delete.dialog';
import { Input } from '@gitroom/react/form/input';
import { Select } from '@gitroom/react/form/select';
import { LoadingComponent } from '@gitroom/frontend/components/layout/loading';
import { PlatformIcon } from '@gitroom/frontend/components/ui/platform.icon.component';
import { useIntegrationList } from '@gitroom/frontend/components/launches/helpers/use.integration.list';
import {
  ReconnectBanner,
  ReconnectChannel,
  ReconnectChannels,
  suggestedFeatures,
} from '@gitroom/frontend/components/launches/reconnect.suggested';
import {
  useAiErrorText,
  useAiSettings,
} from '@gitroom/frontend/components/settings/ai-settings.component';
import { formatDate } from '@gitroom/frontend/components/platform-analytics/analytics.metric';
import { CommentsSubjects } from '@gitroom/frontend/components/comments/comments.subjects';

interface Reply {
  id: string;
  text: string;
  author: string;
  createdAt: string;
  own: boolean;
  hidden?: boolean;
}

interface Comment extends Reply {
  channel: string;
  url: string | null;
  canReply: boolean;
  answered: boolean;
  post: { title: string; url: string | null };
  replies: Reply[];
}

interface Channel {
  id: string;
  name: string;
  picture?: string;
  identifier: string;
  replyMaxLength?: number;
  canHide: boolean;
  error?: { code: string; message?: string };
}

interface CommentsList {
  channels: Channel[];
  comments: Comment[];
}

const PAGE = 30;
const DRAFTS_AT_ONCE = 10;
// the answers after which a reply is surely not there
const NOT_SENT = [
  'already_answered',
  'channel_not_found',
  'channel_unavailable',
  'rate_limited',
  'reply_refused',
  'unsupported_provider',
];

// the ids of two platforms can be the same
const key = (comment: Comment) => `${comment.channel}:${comment.id}`;

const useComments = () => {
  const fetch = useFetch();
  const load = useCallback(async () => {
    const res = await fetch('/comments');
    if (!res.ok) {
      throw new Error(String(res.status));
    }
    return res.json();
  }, []);

  const list = useSWR<CommentsList>('comments', load, {
    revalidateOnFocus: false,
    revalidateOnReconnect: false,
    shouldRetryOnError: false,
  });

  // A channel that fails now keeps the comments that are shown, somebody may
  // have written replies to them
  const reload = useCallback(
    () =>
      list.mutate(
        async (shown) => {
          const next: CommentsList = await load();
          const failed = next.channels.filter((p) => p.error).map((p) => p.id);
          return {
            ...next,
            comments: [
              ...next.comments,
              ...(shown?.comments || []).filter((p) =>
                failed.includes(p.channel)
              ),
            ].sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
          };
        },
        { revalidate: false, throwOnError: false }
      ),
    [list.mutate, load]
  );

  return { ...list, reload };
};

const useCommentsError = () => {
  const t = useT();

  return useCallback(
    (error?: { code?: string; message?: string }) => {
      switch (error?.code) {
        case 'channel_not_found':
          return t('channel_not_found', 'The channel was not found');
        case 'channel_unavailable':
          return t(
            'captions_channel_unavailable',
            'The channel is disabled or has to be reconnected first'
          );
        case 'rate_limited':
          return t(
            'channel_rate_limited',
            'The platform limits the requests of this channel. Try again in a few minutes.'
          );
        case 'already_answered':
          return t(
            'comments_already_answered',
            'Somebody answered this comment in the meantime. Look at the reply before you send another one.'
          );
        case 'comments_refused':
        case 'hide_refused':
        case 'reply_refused':
          return (
            t('channel_refused', 'The platform refused:') +
            ' ' +
            (error.message || '')
          );
        default:
          return t(
            'comments_channel_failed',
            'The platform did not answer. Try again in a few minutes.'
          );
      }
    },
    [t]
  );
};

const CommentText: FC<{
  comment: Reply;
  channel: Channel;
  onHidden: (id: string, hidden: boolean) => void;
}> = ({ comment, channel, onHidden }) => {
  const t = useT();
  const fetch = useFetch();
  const toaster = useToaster();
  const errorText = useCommentsError();
  const [changing, setChanging] = useState(false);

  const hide = useCallback(async () => {
    const hidden = !comment.hidden;
    setChanging(true);
    try {
      const response = await fetch(`/comments/${channel.id}/hide`, {
        method: 'POST',
        body: JSON.stringify({ commentId: comment.id, hidden }),
      });
      if (!response.ok) {
        toaster.show(
          errorText(await response.json().catch(() => ({}))),
          'warning'
        );
        return;
      }
      toaster.show(
        hidden
          ? t(
              'comments_hidden_now',
              'The comment is hidden. You can show it again under “{{all}}”, or later on the platform itself.',
              { all: t('all', 'All') }
            )
          : t('comments_shown_now', 'The comment can be seen again'),
        'success'
      );
      onHidden(comment.id, hidden);
    } catch {
      toaster.show(errorText(), 'warning');
    } finally {
      setChanging(false);
    }
  }, [channel.id, comment, fetch, toaster, errorText, onHidden, t]);

  return (
    <div className="flex flex-col gap-[2px] min-w-0">
      <div className="flex flex-wrap gap-x-[8px] text-[12px] text-textItemBlur">
        <span className="font-[600] text-newTextColor">
          {comment.own
            ? t('comments_you', 'You')
            : comment.author || t('someone', 'Someone')}
        </span>
        {formatDate(comment.createdAt, {
          dateStyle: 'medium',
          timeStyle: 'short',
        })}
        {comment.hidden && <span>{t('comments_hidden', 'Hidden')}</span>}
        {channel.canHide && !comment.own && (
          <button
            type="button"
            onClick={hide}
            disabled={changing}
            className="underline hover:text-newTextColor disabled:opacity-60"
          >
            {comment.hidden
              ? t('comments_show_again', 'Show again')
              : t('comments_hide', 'Hide')}
          </button>
        )}
      </div>
      <div
        dir="auto"
        className={clsx(
          'text-[14px] whitespace-pre-wrap [overflow-wrap:anywhere]',
          comment.hidden && 'opacity-60'
        )}
      >
        {comment.text || t('comments_no_text', '(no text)')}
      </div>
    </div>
  );
};

const CommentRow: FC<{
  comment: Comment;
  channel: Channel;
  text: string;
  drafting: boolean;
  canDraft: boolean;
  setText: (text: string) => void;
  draft: () => void;
  onSent: (reply: Reply) => void;
  onHidden: (id: string, hidden: boolean) => void;
  reload: () => void;
}> = (props) => {
  const {
    comment,
    channel,
    text,
    drafting,
    canDraft,
    setText,
    draft,
    onSent,
    onHidden,
    reload,
  } = props;
  const t = useT();
  const fetch = useFetch();
  const toaster = useToaster();
  const errorText = useCommentsError();
  const [sending, setSending] = useState(false);
  // replies the person was told about, the list can still be without them
  const [told, setTold] = useState<string[]>([]);

  const send = useCallback(async () => {
    // without a known reason the reply can be there all the same
    const unknown = (replyId?: string) => {
      setTold((all) => (replyId ? [...all, replyId] : all));
      toaster.show(
        t(
          'comments_send_unknown',
          'It is not certain that the reply was sent. Look at the post before you send it again.'
        ),
        'warning'
      );
      reload();
    };
    setSending(true);
    try {
      const response = await fetch(`/comments/${channel.id}/reply`, {
        method: 'POST',
        body: JSON.stringify({
          commentId: comment.id,
          message: text.trim(),
          seen: [
            ...comment.replies.filter((p) => p.own).map((p) => p.id),
            ...told,
          ],
        }),
      });
      const answer = await response.json().catch(() => ({}));
      if (!response.ok) {
        if (!NOT_SENT.includes(answer.code)) {
          return unknown(answer.replyId);
        }
        toaster.show(errorText(answer), 'warning');
        if (answer.code === 'already_answered') {
          setTold((all) => (answer.replyId ? [...all, answer.replyId] : all));
          reload();
        }
        return;
      }
      toaster.show(t('comments_sent', 'Reply sent'), 'success');
      onSent(answer);
    } catch {
      unknown();
    } finally {
      setSending(false);
    }
  }, [
    channel.id,
    comment,
    text,
    told,
    fetch,
    toaster,
    errorText,
    onSent,
    reload,
    t,
  ]);

  const askDraft = useCallback(async () => {
    if (
      !text.trim() ||
      (await deleteDialog(
        t('comments_replace', 'The draft replaces the text in the field.'),
        t('comments_replace_yes', 'Write a draft')
      ))
    ) {
      draft();
    }
  }, [text, draft, t]);

  return (
    <li className="flex gap-[12px] p-[16px] mobile:p-[12px] min-w-0">
      <div className="relative w-[36px] h-[36px] shrink-0 mobile:hidden">
        <ImageWithFallback
          src={channel.picture || '/no-picture.jpg'}
          fallbackSrc="/no-picture.jpg"
          alt=""
          width={36}
          height={36}
          className="w-[36px] h-[36px] rounded-[8px]"
        />
        <PlatformIcon
          identifier={channel.identifier}
          size={18}
          className="absolute -bottom-[6px] -end-[6px]"
          iconClassName="rounded-[6px]"
          markClassName="bg-newTableHeader"
        />
      </div>
      <div className="flex-1 flex flex-col gap-[10px] min-w-0">
        <div className="text-[12px] text-textItemBlur truncate">
          {channel.name}
          {' · '}
          {comment.url ? (
            <a
              href={comment.url}
              target="_blank"
              rel="noopener noreferrer"
              className="underline hover:text-newTextColor"
            >
              {comment.post.title || t('comments_open', 'Open the post')}
            </a>
          ) : (
            comment.post.title
          )}
        </div>
        <CommentText comment={comment} channel={channel} onHidden={onHidden} />
        {!!comment.replies.length && (
          <div className="flex flex-col gap-[8px] ps-[12px] border-s-[2px] border-newTableBorder">
            {comment.replies.map((reply) => (
              <CommentText
                key={reply.id}
                comment={reply}
                channel={channel}
                onHidden={onHidden}
              />
            ))}
          </div>
        )}
        {comment.hidden ? null : comment.canReply ? (
          <div className="flex items-end gap-[8px] mobile:flex-col mobile:items-stretch">
            <textarea
              dir="auto"
              rows={text.length > 90 ? 3 : 1}
              maxLength={channel.replyMaxLength}
              value={text}
              disabled={sending || drafting}
              onChange={(event) => setText(event.target.value)}
              aria-label={t('comments_reply_to', 'Reply to {{name}}', {
                name: comment.author || channel.name,
                interpolation: { escapeValue: false },
              })}
              placeholder={
                drafting
                  ? t('comments_drafting', 'Writing a draft...')
                  : t('comments_reply_placeholder', 'Write a reply')
              }
              className="flex-1 min-w-0 min-h-[42px] px-[12px] py-[10px] rounded-[8px] bg-newBgColorInner border border-newTableBorder text-[14px] outline-none focus:border-newTextColor/60 disabled:opacity-60"
            />
            <div className="flex gap-[8px]">
              {canDraft && (
                <Button
                  type="button"
                  secondary={true}
                  onClick={askDraft}
                  disabled={sending || drafting}
                  className="mobile:flex-1"
                >
                  {t('draft', 'Draft')}
                </Button>
              )}
              <Button
                type="button"
                onClick={send}
                disabled={!text.trim() || sending || drafting}
                loading={sending}
                className="mobile:flex-1"
              >
                {t('comments_send', 'Send')}
              </Button>
            </div>
          </div>
        ) : (
          <div className="text-[12px] text-textItemBlur">
            {t(
              'comments_no_reply',
              'The platform takes no reply to this comment'
            )}
          </div>
        )}
      </div>
    </li>
  );
};

export const Comments: FC = () => {
  const t = useT();
  const fetch = useFetch();
  const toaster = useToaster();
  const errorText = useCommentsError();
  const aiError = useAiErrorText();
  const { data, isLoading, mutate, reload } = useComments();
  const { data: integrations } = useIntegrationList();
  const { data: ai } = useAiSettings();
  const [show, setShow] = useState<'unanswered' | 'all'>('unanswered');
  const [channel, setChannel] = useState('');
  const [count, setCount] = useState(PAGE);
  const [texts, setTexts] = useState<Record<string, string>>({});
  const [drafting, setDrafting] = useState<string[]>([]);
  // comments Claude had no reply for, asked again only one by one
  const [skipped, setSkipped] = useState<string[]>([]);
  const [tone, setTone] = useLocalStorage({
    key: 'comments-tone',
    defaultValue: '',
  });

  const channels = data?.channels || [];
  const ofChannel = useMemo(
    () =>
      (data?.comments || []).filter((p) => !channel || p.channel === channel),
    [data, channel]
  );
  const unanswered = ofChannel.filter(
    (p) => !p.answered && p.canReply && !p.hidden
  );
  const list = show === 'all' ? ofChannel : unanswered;
  const shown = list.slice(0, count);
  const failed = channels.filter((p) => p.error);
  const reconnect = ((integrations || []) as ReconnectChannel[]).filter(
    (p) => suggestedFeatures('comments', p).length
  );
  const open = shown
    .filter(
      (p) =>
        p.canReply &&
        !p.answered &&
        !p.hidden &&
        !texts[key(p)]?.trim() &&
        !skipped.includes(key(p))
    )
    .slice(0, DRAFTS_AT_ONCE);

  const draft = useCallback(
    async (comments: Comment[]) => {
      const keys = comments.map(key);
      setDrafting((all) => [...all, ...keys]);
      try {
        const response = await fetch('/comments/drafts', {
          method: 'POST',
          body: JSON.stringify({
            comments: comments.map((comment) => ({
              id: key(comment),
              own: comment.own,
              text: comment.text.slice(0, 10000),
              post: comment.post.title.slice(0, 500),
              replies: comment.replies
                .filter((reply) => !reply.hidden)
                .slice(-10)
                .map((reply) => ({
                  own: reply.own,
                  text: reply.text.slice(0, 10000),
                })),
            })),
            ...(tone.trim() ? { tone: tone.trim() } : {}),
          }),
        });
        const answer = await response.json().catch(() => ({}));
        if (!response.ok) {
          toaster.show(aiError(answer.code || ''), 'warning');
          return;
        }
        const drafts: { id: string; text: string }[] = answer.drafts;
        setTexts((all) => ({
          ...all,
          ...Object.fromEntries(
            drafts.filter((p) => p.text).map((p) => [p.id, p.text])
          ),
        }));
        const without = drafts.filter((p) => !p.text).map((p) => p.id);
        if (without.length) {
          setSkipped((all) => [...all, ...without]);
          toaster.show(
            t(
              'comments_without_draft',
              'There is no usable draft for {{count}} of the comments',
              { count: without.length }
            ),
            'warning'
          );
        }
      } catch {
        toaster.show(aiError(''), 'warning');
      } finally {
        setDrafting((all) => all.filter((p) => !keys.includes(p)));
      }
    },
    [tone, fetch, toaster, aiError, t]
  );

  const sent = useCallback(
    (comment: Comment) => (reply: Reply) => {
      setTexts(({ [key(comment)]: _, ...all }) => all);
      mutate(
        (all) =>
          all && {
            ...all,
            comments: all.comments.map((p) =>
              key(p) === key(comment)
                ? { ...p, answered: true, replies: [...p.replies, reply] }
                : p
            ),
          },
        { revalidate: false }
      );
    },
    [mutate]
  );

  const hid = useCallback(
    (comment: Comment) => (id: string, hidden: boolean) => {
      mutate(
        (all) =>
          all && {
            ...all,
            comments: all.comments.map((p) => {
              if (key(p) !== key(comment)) {
                return p;
              }
              const [changed, ...replies] = [p, ...p.replies].map((one) =>
                one.id === id ? { ...one, hidden } : one
              );
              const seen = replies.filter((reply) => !reply.hidden);
              return {
                ...p,
                hidden: changed.hidden,
                replies,
                answered: (seen[seen.length - 1] || p).own,
              };
            }),
          },
        { revalidate: false }
      );
    },
    [mutate]
  );

  if (isLoading) {
    return (
      <div className="bg-newBgColorInner p-[20px] flex flex-1 flex-col gap-[15px] items-center justify-center">
        <LoadingComponent />
      </div>
    );
  }

  if (!data) {
    return (
      <div className="bg-newBgColorInner p-[20px] flex flex-1 flex-col gap-[15px] items-center justify-center text-center">
        <div className="text-[16px]">
          {t(
            'comments_error',
            'The comments could not be loaded. Try again in a few minutes.'
          )}
        </div>
        <Button onClick={() => mutate()}>{t('try_again', 'Try again')}</Button>
      </div>
    );
  }

  const tabs = [
    {
      id: 'unanswered' as const,
      label: t('comments_unanswered', 'Unanswered'),
      count: unanswered.length,
    },
    { id: 'all' as const, label: t('all', 'All'), count: ofChannel.length },
  ];

  return (
    <div className="bg-newBgColorInner p-[20px] mobile:p-[12px] flex flex-1 flex-col gap-[16px] min-w-0">
      <div className="text-[13px] text-textItemBlur">
        {t(
          'comments_description',
          'The newest comments under the posts of all your channels. A reply is only sent when you press Send.'
        )}
      </div>
      {!!reconnect.length && (
        <ReconnectBanner
          title={t('comments_reconnect_title', 'Reconnect to see all comments')}
          description={t(
            'comments_reconnect_description',
            'These channels were connected without the permission to read and answer comments.'
          )}
        >
          <ReconnectChannels channels={reconnect} />
        </ReconnectBanner>
      )}
      {failed.map((p) => (
        <div
          key={p.id}
          role="status"
          className="text-[14px] p-[12px] rounded-[8px] border border-newTableBorder bg-newTableHeader [overflow-wrap:anywhere]"
        >
          <span className="font-[600]">{p.name}:</span> {errorText(p.error)}
        </div>
      ))}
      {!channels.length ? (
        <div className="text-[14px] text-textItemBlur py-[24px] text-center">
          {t(
            'comments_need_a_channel',
            'Connect a channel whose comments Postiz can read first'
          )}
        </div>
      ) : (
        <>
          <CommentsSubjects />
          <div className="flex items-center gap-[12px] flex-wrap">
            <div className="flex p-[4px] border border-newTableBorder rounded-[8px] text-[14px] font-[500] mobile:w-full">
              {tabs.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  aria-pressed={show === tab.id}
                  onClick={() => {
                    setShow(tab.id);
                    setCount(PAGE);
                  }}
                  className={clsx(
                    'pt-[6px] pb-[5px] px-[12px] min-w-[80px] text-center rounded-[6px] mobile:flex-1 mobile:min-w-0',
                    show === tab.id
                      ? 'text-textItemFocused bg-boxFocused'
                      : 'text-textItemBlur'
                  )}
                >
                  {tab.label} <span className="tabular-nums">{tab.count}</span>
                </button>
              ))}
            </div>
            <Select
              label=""
              name="channel"
              disableForm={true}
              hideErrors={true}
              className="w-[220px] mobile:w-full"
              aria-label={t('comments_channel', 'Channel')}
              value={channel}
              onChange={(event) => {
                setChannel(event.target.value);
                setCount(PAGE);
              }}
            >
              <option value="">
                {t('analytics_all_channels', 'All channels')}
              </option>
              {channels.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          </div>
          {ai && !ai.hasKey && (
            <div className="text-[13px] text-textItemBlur">
              {t(
                'comments_need_a_key',
                'With a Claude API key in the settings Postiz can also write drafts of the replies.'
              )}{' '}
              <Link href="/settings?tab=global_settings" className="underline">
                {t('open_settings', 'Open the settings')}
              </Link>
            </div>
          )}
          {ai?.hasKey && !!list.length && (
            <div className="flex items-center gap-[12px] mobile:flex-col mobile:items-stretch">
              <div className="flex-1 max-w-[520px] mobile:max-w-none">
                <Input
                  label=""
                  name="tone"
                  disableForm={true}
                  removeError={true}
                  maxLength={500}
                  aria-label={t('comments_tone', 'How replies should sound')}
                  placeholder={t(
                    'comments_tone_placeholder',
                    'How replies should sound, for example: friendly, one emoji'
                  )}
                  value={tone}
                  onChange={(event) => setTone(event.target.value)}
                />
              </div>
              {!!open.length && (
                <Button
                  type="button"
                  onClick={() => draft(open)}
                  disabled={!!drafting.length}
                  loading={drafting.length > 1}
                >
                  {t('comments_draft_these', 'Write drafts for {{count}}', {
                    count: open.length,
                  })}
                </Button>
              )}
            </div>
          )}
          {!shown.length ? (
            <div className="text-[14px] text-textItemBlur py-[24px] text-center">
              {ofChannel.length
                ? t('comments_all_answered', 'Every comment is answered')
                : t('comments_empty', 'No comments yet')}
            </div>
          ) : (
            <ul className="flex flex-col divide-y divide-newTableBorder rounded-[12px] border border-newTableBorder bg-newTableHeader">
              {shown.map((comment) => (
                <CommentRow
                  key={key(comment)}
                  comment={comment}
                  channel={channels.find((p) => p.id === comment.channel)!}
                  text={texts[key(comment)] || ''}
                  drafting={drafting.includes(key(comment))}
                  canDraft={!!ai?.hasKey}
                  setText={(text) =>
                    setTexts((all) => ({ ...all, [key(comment)]: text }))
                  }
                  draft={() => draft([comment])}
                  onSent={sent(comment)}
                  onHidden={hid(comment)}
                  reload={reload}
                />
              ))}
            </ul>
          )}
          {list.length > shown.length && (
            <button
              type="button"
              onClick={() => setCount(count + PAGE)}
              className="self-center text-[14px] underline text-textItemBlur hover:text-newTextColor"
            >
              {t('show_more', '+ Show more')}
            </button>
          )}
        </>
      )}
    </div>
  );
};
