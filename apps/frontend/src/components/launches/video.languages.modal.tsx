'use client';

import React, {
  ChangeEvent,
  FC,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import useSWR from 'swr';
import clsx from 'clsx';
import i18next from 'i18next';
import { chunk } from 'lodash';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { parseSrt } from '@gitroom/helpers/utils/parse.srt';
import { timer } from '@gitroom/helpers/utils/timer';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { useModals } from '@gitroom/frontend/components/layout/new-modal';
import { useToaster } from '@gitroom/react/toaster/toaster';
import { Button } from '@gitroom/react/form/button';
import { Checkbox } from '@gitroom/react/form/checkbox';
import { Input } from '@gitroom/react/form/input';
import { Textarea } from '@gitroom/react/form/textarea';
import { readSrt } from '@gitroom/frontend/components/new-launch/providers/captions/srt.captions';
import { useCaptionsRefusal } from '@gitroom/frontend/components/launches/upload.captions.modal';
import {
  formatDollars,
  useAiErrorText,
  useAiSettings,
} from '@gitroom/frontend/components/settings/ai-settings.component';

const LANGUAGES = [
  'en',
  'ar',
  'es',
  'pt',
  'fr',
  'de',
  'it',
  'ru',
  'uk',
  'az',
  'fa',
  'ur',
  'hi',
  'id',
  'el',
  'ro',
  'bg',
  'sr',
  'pl',
  'ja',
  'ko',
  'tr',
];
// a request has to be answered within a minute
const LINES_AT_ONCE = 25;
const REQUESTS_AT_ONCE = 4;

interface VideoLanguages {
  title: string;
  description: string;
  language: string;
  languageFixed: boolean;
  languages: string[];
  maxTitle: number;
  maxDescriptionBytes: number;
}

interface Translation {
  title: string;
  description: string;
  lines: string[];
}

interface Draft {
  title: string;
  description: string;
  captions: string;
  saved?: 'saved' | 'exists';
}

const base = (language: string) => language.toLowerCase().split('-')[0];

const isLanguage = (language: string) =>
  /^[a-z]{2,3}(-[a-z0-9]{2,8})*$/i.test(language);

const bytes = (text: string) => new TextEncoder().encode(text).length;

const isValid = ({ title, description }: Draft, video: VideoLanguages) =>
  !!title.trim() &&
  title.length <= video.maxTitle &&
  bytes(description) <= video.maxDescriptionBytes;

const useVideoLanguages = (postId: string) => {
  const fetch = useFetch();
  const load = useCallback(async () => {
    const res = await fetch(`/posts/${postId}/languages`);
    if (!res.ok) {
      throw await res.json().catch(() => ({}));
    }
    return res.json();
  }, [postId]);

  return useSWR<VideoLanguages>(`video-languages-${postId}`, load, {
    revalidateOnFocus: false,
    revalidateOnReconnect: false,
    shouldRetryOnError: false,
  });
};

const useLanguageName = () => {
  return useMemo(() => {
    const names = new Intl.DisplayNames([i18next.resolvedLanguage || 'en'], {
      type: 'language',
      fallback: 'code',
    });
    return (language: string) => {
      try {
        const name = names.of(language) || language;
        return (
          name.charAt(0).toLocaleUpperCase(i18next.resolvedLanguage) +
          name.slice(1)
        );
      } catch {
        return language;
      }
    };
  }, []);
};

export const VideoLanguagesModal: FC<{ postId: string }> = ({ postId }) => {
  const t = useT();
  const fetch = useFetch();
  const modal = useModals();
  const toaster = useToaster();
  const refusal = useCaptionsRefusal();
  const aiError = useAiErrorText();
  const languageName = useLanguageName();
  const { data: ai, mutate: reloadAi } = useAiSettings();
  const { data: video, error, mutate } = useVideoLanguages(postId);
  const [from, setFrom] = useState('');
  const [withCaptions, setWithCaptions] = useState(true);
  const [file, setFile] = useState<{ name: string; text: string } | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [progress, setProgress] = useState<{
    done: number;
    all: number;
  } | null>(null);
  const [noCaptions, setNoCaptions] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [current, setCurrent] = useState('');
  const [saving, setSaving] = useState(false);
  // finished parts are paid for: a second try only asks for the others
  const parts = useRef<{ source: string; done: Record<string, Translation> }>({
    source: '',
    done: {},
  });
  const closed = useRef(false);
  const source = (video?.languageFixed ? video.language : from).trim();
  // a video with pt-BR gets new texts there, not a second Portuguese
  const targets = selected
    .filter((language) => language !== base(source))
    .map(
      (language) =>
        video?.languages.find((p) => p === language) ||
        video?.languages.find((p) => base(p) === language) ||
        language
    );

  useEffect(() => {
    closed.current = false;
    return () => {
      closed.current = true;
    };
  }, []);

  useEffect(() => {
    if (video) {
      setFrom((value) => value || video.language);
    }
  }, [video]);

  const readError = useCallback(
    (answer: { code?: string; message?: string }) =>
      answer.code
        ? refusal(0, answer)
        : t('languages_load_failed', 'The video could not be loaded'),
    [refusal, t]
  );

  const loadFile = useCallback(async (event: ChangeEvent<HTMLInputElement>) => {
    const chosen = event.target.files?.[0];
    event.target.value = '';
    if (chosen) {
      setFile({ name: chosen.name, text: await readSrt(chosen) });
    }
  }, []);

  const translatePart = useCallback(
    async (body: object): Promise<Translation> => {
      for (let attempt = 1; ; attempt++) {
        const response = await fetch('/posts/translate', {
          method: 'POST',
          body: JSON.stringify(body),
        });
        const answer = await response.json().catch(() => ({}));
        if (response.ok) {
          return answer;
        }
        const wait = ['ai_rate_limited', 'ai_unavailable'].includes(
          answer.code
        );
        if (attempt === 3 || (!wait && answer.code !== 'ai_failed')) {
          throw new Error(answer.code || 'ai_failed');
        }
        if (wait) {
          await timer(20000);
        }
        if (closed.current) {
          throw new Error(answer.code);
        }
      }
    },
    [fetch]
  );

  const translate = useCallback(async () => {
    setProgress({ done: 0, all: 0 });
    try {
      let srt = '';
      if (withCaptions) {
        if (file) {
          srt = file.text;
        } else {
          const response = await fetch(
            `/posts/${postId}/captions?language=${encodeURIComponent(source)}`
          );
          const answer = await response.json().catch(() => ({}));
          if (!response.ok) {
            toaster.show(readError(answer), 'warning');
            return;
          }
          srt = answer.captions;
        }
      }
      const captions = parseSrt(srt || '');
      if (file && withCaptions && !captions.length) {
        toaster.show(
          t('languages_srt_empty', 'This .srt file has no captions'),
          'warning'
        );
        return;
      }
      setNoCaptions(withCaptions && !captions.length);

      const key = JSON.stringify([source, video, captions]);
      const same = parts.current.source === key;
      if (!same) {
        parts.current = { source: key, done: {} };
      }
      const { done } = parts.current;
      // the first one is for the title and the description
      const pieces: string[][] = [
        [],
        ...chunk(
          captions.map(({ text }) => text),
          LINES_AT_ONCE
        ),
      ];
      const all = targets.flatMap((language) =>
        pieces.map((lines, index) => ({
          id: `${language}:${index}`,
          body: {
            from: source,
            language,
            title: video!.title,
            maxTitle: video!.maxTitle,
            description: index ? '' : video!.description,
            lines,
          },
        }))
      );
      const open = all.filter(({ id }) => !done[id]);
      setProgress({ done: all.length - open.length, all: all.length });

      let failure = '';
      const work = async () => {
        while (open.length && !failure && !closed.current) {
          const { id, body } = open.shift()!;
          try {
            done[id] = await translatePart(body);
            setProgress((value) => value && { ...value, done: value.done + 1 });
          } catch (err) {
            failure = (err as Error)?.message || 'ai_failed';
          }
        }
      };
      await Promise.all(Array.from({ length: REQUESTS_AT_ONCE }, work));
      if (closed.current) {
        return;
      }
      reloadAi();
      if (failure) {
        toaster.show(
          `${aiError(failure)} ${t(
            'languages_parts_kept',
            'What is translated already is kept for the next try.'
          )}`,
          'warning'
        );
        return;
      }

      setDrafts((drafts) =>
        Object.fromEntries(
          targets.map((language) => {
            // what was changed or saved before going back
            if (same && drafts[language]) {
              return [language, drafts[language]];
            }
            const lines = pieces.flatMap(
              (_, index) => done[`${language}:${index}`].lines
            );
            return [
              language,
              {
                title: done[`${language}:0`].title,
                description: done[`${language}:0`].description,
                captions: captions
                  .map(
                    ({ time }, index) =>
                      `${index + 1}\n${time}\n${lines[index]}\n`
                  )
                  .join('\n'),
              },
            ];
          })
        )
      );
      setCurrent(targets[0]);
    } catch {
      toaster.show(aiError('ai_failed'), 'warning');
    } finally {
      setProgress(null);
    }
  }, [
    source,
    withCaptions,
    file,
    targets,
    video,
    postId,
    fetch,
    toaster,
    readError,
    aiError,
    translatePart,
    reloadAi,
    t,
  ]);

  const change = useCallback(
    (language: string, values: Partial<Draft>) =>
      setDrafts((all) => ({
        ...all,
        [language]: { ...all[language], ...values },
      })),
    []
  );

  const save = useCallback(async () => {
    setSaving(true);
    try {
      for (const [language, draft] of Object.entries(drafts)) {
        if (draft.saved) {
          continue;
        }
        setCurrent(language);
        const response = await fetch(`/posts/${postId}/languages`, {
          method: 'POST',
          body: JSON.stringify({
            from: source,
            language,
            title: draft.title.trim(),
            description: draft.description,
            ...(draft.captions.trim() ? { captions: draft.captions } : {}),
          }),
        });
        const answer = await response.json().catch(() => ({}));
        if (!response.ok) {
          toaster.show(
            `${languageName(language)}: ${
              answer.code
                ? refusal(response.status, answer)
                : t('languages_save_failed', 'The language could not be added')
            }`,
            'warning'
          );
          return;
        }
        change(language, {
          saved: answer.captions === 'exists' ? 'exists' : 'saved',
        });
      }
      mutate();
      toaster.show(t('languages_saved', 'The languages were added'), 'success');
    } catch {
      toaster.show(
        t('languages_save_failed', 'The language could not be added'),
        'warning'
      );
    } finally {
      setSaving(false);
    }
  }, [
    drafts,
    source,
    postId,
    fetch,
    toaster,
    refusal,
    languageName,
    change,
    mutate,
    t,
  ]);

  if (error && !video) {
    return <div className="text-[14px]">{readError(error)}</div>;
  }

  if (!video) {
    return (
      <div className="text-[14px] animate-pulse">
        {t('loading', 'Loading...')}
      </div>
    );
  }

  const draft = drafts[current];
  if (draft) {
    const all = Object.entries(drafts);
    const saved = all.every(([, p]) => p.saved);
    const wrong = all
      .filter(([, p]) => !p.saved && !isValid(p, video))
      .map(([language]) => languageName(language));

    return (
      <div className="flex flex-col gap-[16px]">
        {noCaptions && (
          <div role="status" className="text-[14px] text-textItemBlur">
            {t(
              'languages_no_captions',
              'The video has no captions in its own language, only the title and the description were translated. Go back and choose an .srt file to translate the captions too.'
            )}
          </div>
        )}
        <div className="flex flex-wrap gap-[8px]">
          {all.map(([language, p]) => (
            <button
              key={language}
              type="button"
              aria-pressed={current === language}
              onClick={() => setCurrent(language)}
              className={clsx(
                'h-[36px] px-[12px] rounded-[8px] border text-[14px]',
                current === language
                  ? 'text-textItemFocused bg-boxFocused border-transparent'
                  : 'text-textItemBlur border-newTableBorder'
              )}
            >
              {languageName(language)}
              {!!p.saved && ' ✓'}
            </button>
          ))}
        </div>
        {draft.saved === 'exists' && (
          <div role="status" className="text-[14px] text-textItemBlur">
            {t(
              'languages_captions_exist',
              'The title and the description were saved. The video already had captions in this language, they stay as they are.'
            )}
          </div>
        )}
        <Input
          name="title"
          dir="auto"
          lang={current}
          disableForm={true}
          disabled={saving || !!draft.saved}
          label={t('title', 'Title')}
          value={draft.title}
          onChange={(event) => change(current, { title: event.target.value })}
          error={
            draft.title.length > video.maxTitle
              ? t(
                  'languages_title_long',
                  'The title is too long: {{count}} of {{max}} characters',
                  { count: draft.title.length, max: video.maxTitle }
                )
              : ''
          }
        />
        <Textarea
          name="description"
          dir="auto"
          lang={current}
          disableForm={true}
          disabled={saving || !!draft.saved}
          label={t('description', 'Description')}
          className="!text-textColor"
          value={draft.description}
          onChange={(event) =>
            change(current, { description: event.target.value })
          }
          error={
            bytes(draft.description) > video.maxDescriptionBytes
              ? t(
                  'languages_description_long',
                  'The description is too long: {{count}} of {{max}} bytes',
                  {
                    count: bytes(draft.description),
                    max: video.maxDescriptionBytes,
                  }
                )
              : ''
          }
        />
        {!!draft.captions && (
          <Textarea
            name="captions"
            dir="auto"
            lang={current}
            disableForm={true}
            disabled={saving || !!draft.saved}
            label={t('captions_srt', 'Captions (SRT)')}
            className="h-[240px] !text-textColor"
            value={draft.captions}
            onChange={(event) =>
              change(current, { captions: event.target.value })
            }
          />
        )}
        {!!wrong.length && (
          <div role="alert" className="text-[14px] text-red-400">
            {t(
              'languages_check',
              'Check the title and the description of: {{names}}',
              {
                names: wrong.join(', '),
                interpolation: { escapeValue: false },
              }
            )}
          </div>
        )}
        <div className="flex justify-end gap-[10px] pt-[8px] border-t border-tableBorder">
          {!saved && (
            <Button
              type="button"
              onClick={() => setCurrent('')}
              disabled={saving}
              secondary={true}
            >
              {t('back', 'Back')}
            </Button>
          )}
          {saved ? (
            <Button type="button" onClick={() => modal.closeCurrent()}>
              {t('close', 'Close')}
            </Button>
          ) : (
            <Button
              type="button"
              onClick={save}
              disabled={!!wrong.length || saving}
              loading={saving}
            >
              {t('languages_save', 'Add to the video')}
            </Button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-[16px]">
      <div className="text-[14px] text-textItemBlur">
        {t(
          'languages_description',
          'Claude translates the title, the description and the captions. You read and change every translation before it is added to the video.'
        )}
      </div>
      <div className="text-[14px] font-[600]" dir="auto">
        {video.title}
      </div>
      <Input
        name="from"
        disableForm={true}
        disabled={!!progress || video.languageFixed}
        label={
          video.languageFixed
            ? t(
                'languages_from_fixed',
                'Language of the title and the description, as set on the platform'
              )
            : t('languages_from', 'Language of the video, as a code such as tr')
        }
        value={video.languageFixed ? video.language : from}
        onChange={(event) => setFrom(event.target.value)}
        error={
          source && !isLanguage(source)
            ? t('languages_code_invalid', 'Write a code such as tr or en')
            : ''
        }
      />
      <div className="flex flex-col gap-[10px]">
        <div className="text-[14px]">
          <Checkbox
            disableForm={true}
            checked={withCaptions}
            onChange={() => setWithCaptions(!withCaptions)}
            label={t('languages_with_captions', 'Translate the captions too')}
          />
        </div>
        {withCaptions && (
          <div className="flex items-center gap-[10px] min-w-0">
            <label className="h-[40px] px-[16px] flex items-center shrink-0 cursor-pointer border-newTableBorder border rounded-[8px] text-[14px] hover:opacity-80 focus-within:border-newTextColor/60">
              {t('captions_choose_srt', 'Choose an .srt file')}
              <input
                type="file"
                accept=".srt"
                className="sr-only"
                disabled={!!progress}
                onChange={loadFile}
              />
            </label>
            <div className="text-[14px] truncate">
              {file
                ? file.name
                : t(
                    'languages_captions_of_video',
                    'Without a file the captions of the video are used'
                  )}
            </div>
          </div>
        )}
      </div>
      <div className="flex flex-col gap-[8px]">
        <div className="text-[14px]">{t('languages_to', 'Translate to')}</div>
        <div className="flex flex-wrap gap-[8px]">
          {LANGUAGES.filter((language) => language !== base(source)).map(
            (language) => (
              <button
                key={language}
                type="button"
                aria-pressed={selected.includes(language)}
                disabled={!!progress}
                onClick={() =>
                  setSelected(
                    selected.includes(language)
                      ? selected.filter((p) => p !== language)
                      : [...selected, language]
                  )
                }
                className={clsx(
                  'h-[36px] px-[12px] rounded-[8px] border text-[14px]',
                  selected.includes(language)
                    ? 'text-textItemFocused bg-boxFocused border-transparent'
                    : 'text-textItemBlur border-newTableBorder'
                )}
              >
                {languageName(language)}
                {video.languages.some((p) => base(p) === language) &&
                  ` · ${t('languages_there', 'on the video')}`}
              </button>
            )
          )}
        </div>
      </div>
      {ai && (
        <div className="text-[12px] text-textItemBlur">
          {ai.hasKey
            ? t('assistant_spent', 'This month: {{spent}} of {{limit}}', {
                interpolation: { escapeValue: false },
                spent: formatDollars(ai.spent),
                limit: formatDollars(ai.monthlyLimit || 0, 0),
              })
            : aiError('ai_not_configured')}
        </div>
      )}
      <div className="flex items-center justify-end gap-[10px] pt-[8px] border-t border-tableBorder">
        {!!progress?.all && (
          <div role="status" className="flex-1 text-[14px] tabular-nums">
            {t('languages_progress', 'Translating: {{done}} of {{all}} parts', {
              ...progress,
            })}
          </div>
        )}
        <Button
          type="button"
          onClick={translate}
          disabled={
            !isLanguage(source) || !targets.length || !ai?.hasKey || !!progress
          }
          loading={!!progress}
        >
          {t('languages_translate', 'Translate')}
        </Button>
      </div>
    </div>
  );
};
