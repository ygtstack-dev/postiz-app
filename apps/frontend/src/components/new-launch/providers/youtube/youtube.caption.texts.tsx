'use client';

import { FC, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import clsx from 'clsx';
import { escape } from 'lodash';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { parseSrt } from '@gitroom/helpers/utils/parse.srt';
import { stripHtmlValidation } from '@gitroom/helpers/utils/strip.html.validation';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { useToaster } from '@gitroom/react/toaster/toaster';
import { Button } from '@gitroom/react/form/button';
import { Checkbox } from '@gitroom/react/form/checkbox';
import { Textarea } from '@gitroom/react/form/textarea';
import { deleteDialog } from '@gitroom/react/helpers/delete.dialog';
import { useModals } from '@gitroom/frontend/components/layout/new-modal';
import { useSettings } from '@gitroom/frontend/components/launches/helpers/use.values';
import { useIntegration } from '@gitroom/frontend/components/launches/helpers/use.integration';
import { useLaunchStore } from '@gitroom/frontend/components/new-launch/store';
import { formatPosition } from '@gitroom/frontend/components/platform-analytics/analytics.metric';
import { useAiErrorText } from '@gitroom/frontend/components/settings/ai-settings.component';

interface CaptionTexts {
  titles: string[];
  description: string;
  chapters: { at: number; title: string }[];
}

// The text of a post, cleaned the same way as when it is posted
export const youtubeDescription = (content = '') =>
  stripHtmlValidation(
    'normal',
    content,
    true,
    false,
    !/<\/?[a-z][\s\S]*>/i.test(content)
  ).trim();

const presentDescription = (id: string) => {
  const { internal, global } = useLaunchStore.getState();
  const own = internal.find((p) => p.integration.id === id)?.integrationValue;
  return youtubeDescription((own?.length ? own : global)[0]?.content);
};

// The channel shares its text with the other channels of the post
const isShared = (id: string) => {
  const { internal, selectedIntegrations } = useLaunchStore.getState();
  return (
    selectedIntegrations.length > 1 &&
    !internal.some((p) => p.integration.id === id)
  );
};

const setDescription = (id: string, description: string) => {
  const store = useLaunchStore.getState();
  const content = description
    .split('\n')
    .map((line) => `<p>${escape(line)}</p>`)
    .join('');
  if (isShared(id)) {
    store.addRemoveInternal(id);
  }
  if (useLaunchStore.getState().internal.some((p) => p.integration.id === id)) {
    store.setInternalValueText(id, 0, content);
  } else {
    store.setGlobalValueText(0, content);
  }
  // the editor reads its text only when it is built
  store.setLoaded?.(false);
};

// What is picked, the rest is empty
type Picked = Record<'title' | 'description' | 'chapters', string>;

const CaptionTextsModal: FC<{
  texts: CaptionTexts;
  shared: boolean;
  present: string;
  onUse: (picked: Picked) => Promise<boolean>;
}> = ({ texts, shared, present, onUse }) => {
  const t = useT();
  const modal = useModals();
  const [title, setTitle] = useState('');
  const [withDescription, setWithDescription] = useState(!present);
  // a list of chapters starts at 0:00, a second one below it helps nobody
  const [withChapters, setWithChapters] = useState(
    !!texts.chapters.length && !/^\s*(0?0:)?0?0:00\b/m.test(present)
  );
  const [description, setText] = useState(texts.description);
  const [chapters, setChapters] = useState(
    texts.chapters
      .map(({ at, title }) => `${formatPosition(at, 1)} ${title}`)
      .join('\n')
  );
  const picked = useMemo(
    () => ({
      title,
      description: withDescription ? description.trim() : '',
      chapters: withChapters ? chapters.trim() : '',
    }),
    [title, withDescription, description, withChapters, chapters]
  );

  const save = useCallback(async () => {
    if (await onUse(picked)) {
      modal.closeCurrent();
    }
  }, [picked, onUse, modal]);

  return (
    <div className="flex flex-col gap-[16px]">
      <div className="text-[14px] text-textItemBlur">
        {t(
          'caption_texts_description',
          'Pick what you want to use and change the texts as you like. What you do not pick stays as it is in the post.'
        )}
      </div>
      {!!texts.titles.length && (
        <div className="flex flex-col gap-[8px]">
          <div className="text-[14px]">{t('title', 'Title')}</div>
          {texts.titles.map((p) => (
            <button
              key={p}
              type="button"
              dir="auto"
              aria-pressed={title === p}
              onClick={() => setTitle(title === p ? '' : p)}
              className={clsx(
                'min-h-[40px] px-[12px] py-[8px] rounded-[8px] border text-[14px] text-start [overflow-wrap:anywhere]',
                title === p
                  ? 'text-textItemFocused bg-boxFocused border-transparent'
                  : 'border-newTableBorder hover:border-newTextColor/60'
              )}
            >
              {p}
            </button>
          ))}
        </div>
      )}
      <div className="text-[14px]">
        <Checkbox
          disableForm={true}
          checked={withDescription}
          onChange={() => setWithDescription(!withDescription)}
          label={t('caption_texts_with_description', 'Use this description')}
        />
      </div>
      {withDescription && (
        <Textarea
          name="description"
          dir="auto"
          disableForm={true}
          label={t('description', 'Description')}
          className="!text-textColor"
          value={description}
          onChange={(event) => setText(event.target.value)}
        />
      )}
      {!!texts.chapters.length && (
        <div className="text-[14px]">
          <Checkbox
            disableForm={true}
            checked={withChapters}
            onChange={() => setWithChapters(!withChapters)}
            label={t(
              'caption_texts_with_chapters',
              'Add the chapters below the description'
            )}
          />
        </div>
      )}
      {withChapters && (
        <Textarea
          name="chapters"
          dir="auto"
          disableForm={true}
          label={t('caption_texts_chapters', 'Chapters')}
          className="!text-textColor"
          value={chapters}
          onChange={(event) => setChapters(event.target.value)}
        />
      )}
      {!texts.chapters.length && (
        <div className="text-[14px] text-textItemBlur">
          {t(
            'caption_texts_no_chapters',
            'There are no chapters YouTube would take: it needs at least three, each ten seconds or longer.'
          )}
        </div>
      )}
      {shared && (
        <div className="text-[14px] text-textItemBlur">
          {t(
            'caption_texts_shared',
            'The description is only set for this channel, the other channels of the post keep their text.'
          )}
        </div>
      )}
      <div className="flex justify-end gap-[10px] pt-[8px] border-t border-tableBorder">
        <Button
          type="button"
          secondary={true}
          onClick={() => modal.closeCurrent()}
        >
          {t('close', 'Close')}
        </Button>
        <Button
          type="button"
          onClick={save}
          disabled={!Object.values(picked).some((p) => p)}
        >
          {t('caption_texts_use', 'Use')}
        </Button>
      </div>
    </div>
  );
};

export const YoutubeCaptionTexts: FC = () => {
  const t = useT();
  const fetch = useFetch();
  const modal = useModals();
  const toaster = useToaster();
  const aiError = useAiErrorText();
  const { getValues, setValue, watch, formState } = useSettings();
  const { integration } = useIntegration();
  const id = integration?.id || '';
  // the settings are also shown on their own, without the text of the post, and
  // a set has one text for all its channels
  const inEditor = useLaunchStore(
    (state) =>
      !state.isCreateSet &&
      state.selectedIntegrations.some((p) => p.integration.id === id)
  );
  const captions = watch('captions');
  const hasCaptions = useMemo(
    () => !!parseSrt(captions || '').length,
    [captions]
  );
  const [loading, setLoading] = useState(false);
  const closed = useRef(false);

  useEffect(() => {
    closed.current = false;
    return () => {
      closed.current = true;
    };
  }, []);

  const onUse = useCallback(
    async ({ title, description, chapters }: Picked) => {
      const present = {
        title: (getValues('title') || '').trim(),
        description: presentDescription(id),
      };
      const replaced = [
        ...(title && present.title && present.title !== title
          ? [t('title', 'Title')]
          : []),
        ...(description &&
        present.description &&
        present.description !== description
          ? [t('description', 'Description')]
          : []),
      ];
      if (
        replaced.length &&
        !(await deleteDialog(
          t(
            'caption_texts_replace',
            'This replaces what is in the post now: {{names}}',
            {
              names: replaced.join(', '),
              interpolation: { escapeValue: false },
            }
          ),
          t('caption_texts_replace_yes', 'Replace')
        ))
      ) {
        return false;
      }

      if (title) {
        setValue('title', title, { shouldDirty: true, shouldValidate: true });
      }
      if (description || chapters) {
        setDescription(
          id,
          [description || present.description, chapters]
            .filter((p) => p)
            .join('\n\n')
        );
      }
      return true;
    },
    [id, getValues, setValue, t]
  );

  const suggest = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch('/posts/caption-texts', {
        method: 'POST',
        body: JSON.stringify({
          integration: id,
          captions,
          title: (getValues('title') || '').slice(0, 500),
          description: presentDescription(id).slice(0, 10000),
        }),
      });
      const answer = await response.json().catch(() => ({}));
      if (closed.current) {
        return;
      }
      if (!response.ok) {
        toaster.show(aiError(answer.code || ''), 'warning');
        return;
      }
      modal.openModal({
        title: t('caption_texts', 'Suggestions from the captions'),
        size: '700px',
        // the answer was paid for
        askClose: true,
        children: (
          <CaptionTextsModal
            texts={answer}
            shared={isShared(id)}
            present={presentDescription(id)}
            onUse={onUse}
          />
        ),
      });
    } catch {
      toaster.show(aiError(''), 'warning');
    } finally {
      setLoading(false);
    }
  }, [id, captions, getValues, fetch, toaster, modal, aiError, onUse, t]);

  if (!inEditor) {
    return null;
  }

  return (
    <div className="flex flex-col items-start gap-[6px] mb-[18px]">
      <Button
        type="button"
        onClick={suggest}
        disabled={!hasCaptions || !!formState.errors.captions || loading}
        loading={loading}
      >
        {t('caption_texts_suggest', 'Suggest from captions')}
      </Button>
      <div className="text-[12px] opacity-70">
        {t(
          'caption_texts_note',
          'Claude writes titles, a description and chapters from the captions, with one request on your own API key. Nothing changes until you pick something.'
        )}
      </div>
    </div>
  );
};
