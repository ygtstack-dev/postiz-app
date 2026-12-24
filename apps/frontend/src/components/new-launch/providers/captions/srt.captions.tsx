'use client';

import {
  ChangeEvent,
  FC,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { useSettings } from '@gitroom/frontend/components/launches/helpers/use.values';
import { useIntegration } from '@gitroom/frontend/components/launches/helpers/use.integration';
import { useMediaDirectory } from '@gitroom/react/helpers/use.media.directory';
import { hasExtension } from '@gitroom/helpers/utils/has.extension';
import { parseSrt } from '@gitroom/helpers/utils/parse.srt';
import {
  CaptionProblem,
  captionProblems,
} from '@gitroom/helpers/utils/caption.problems';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { Textarea } from '@gitroom/react/form/textarea';
import { Input } from '@gitroom/react/form/input';

// Turkish subtitle programs on Windows save windows-1254, never valid UTF-8
export const readSrt = async (file: File) => {
  const bytes = await file.arrayBuffer();
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1254').decode(bytes);
  }
};

const MAX_PROBLEMS = 10;

// In seconds, nothing when the browser can not tell
const useVideoLength = (path: string) => {
  const [length, setLength] = useState<number | undefined>();

  useEffect(() => {
    setLength(undefined);
    if (!path) {
      return;
    }
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.onloadedmetadata = () => setLength(video.duration);
    video.src = path;
    return () => {
      video.onloadedmetadata = null;
      // stops the download
      video.removeAttribute('src');
      video.load();
    };
  }, [path]);

  return length;
};

const CaptionProblems: FC<{ captions: string }> = ({ captions }) => {
  const t = useT();
  const { value } = useIntegration();
  const mediaDir = useMediaDirectory();
  const video = value?.[0]?.image?.find((p) => hasExtension(p.path, 'mp4'));
  const length = useVideoLength(video ? mediaDir.set(video.path) : '');
  const list = useMemo(
    () => captionProblems(parseSrt(captions), length),
    [captions, length]
  );
  const names: Record<CaptionProblem, string> = {
    backwards: t('captions_problem_backwards', 'the time goes backwards'),
    overlap: t('captions_problem_overlap', 'overlaps the one before it'),
    too_fast: t('captions_problem_too_fast', 'too fast to read'),
    after_end: t('captions_problem_after_end', 'after the end of the video'),
  };

  if (!list.length) {
    return null;
  }

  return (
    <div className="flex flex-col gap-[8px] mb-[18px] p-[12px] rounded-[8px] border border-newTableBorder bg-newBgColorInner text-[12px] min-w-0">
      <div role="status">
        {t(
          'captions_problems',
          'Check these captions, the post goes out with them all the same:'
        )}
      </div>
      <ul className="flex flex-col gap-[8px]">
        {list.slice(0, MAX_PROBLEMS).map(({ time, text, problems }, index) => (
          <li key={index} className="flex flex-col gap-[2px] min-w-0">
            <span className="text-textItemBlur tabular-nums">
              {time} · {problems.map((problem) => names[problem]).join(', ')}
            </span>
            <span dir="auto" className="truncate">
              {text}
            </span>
          </li>
        ))}
      </ul>
      {list.length > MAX_PROBLEMS && (
        <div>
          {t('captions_problems_more', 'and {{count}} more', {
            count: list.length - MAX_PROBLEMS,
          })}
        </div>
      )}
    </div>
  );
};

export const SrtCaptions: FC<{
  languagePlaceholder: string;
  withName?: boolean;
}> = ({ languagePlaceholder, withName }) => {
  const t = useT();
  const { register, setValue, watch } = useSettings();
  const captions = watch('captions');

  const loadFile = useCallback(
    async (event: ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      event.target.value = '';
      if (!file) {
        return;
      }

      setValue('captions', await readSrt(file), {
        shouldDirty: true,
        shouldValidate: true,
      });
    },
    [setValue]
  );

  return (
    <div className="flex flex-col mt-[18px]">
      <div className="flex gap-[10px] mb-[8px]">
        <label className="h-[30px] px-[12px] flex items-center cursor-pointer border-newTableBorder border rounded-[8px] text-[12px] opacity-70 hover:opacity-100 focus-within:opacity-100 focus-within:border-newTextColor/60">
          {t('captions_load_srt', 'Load an .srt file')}
          <input
            type="file"
            accept=".srt"
            className="sr-only"
            onChange={loadFile}
          />
        </label>
        {!!captions && (
          <button
            type="button"
            onClick={() =>
              setValue('captions', '', {
                shouldDirty: true,
                shouldValidate: true,
              })
            }
            className="h-[30px] px-[12px] flex items-center cursor-pointer border-newTableBorder border rounded-[8px] text-[12px] opacity-70 hover:opacity-100 focus-visible:opacity-100 focus-visible:border-newTextColor/60"
          >
            {t('remove', 'Remove')}
          </button>
        )}
      </div>
      <Textarea
        label={t('captions_srt', 'Captions (SRT)')}
        placeholder={'1\n00:00:00,000 --> 00:00:02,000\n...'}
        {...register('captions')}
      />
      {!!captions && (
        <>
          <CaptionProblems captions={captions} />
          <Input
            label={t('captions_language', 'Captions language')}
            placeholder={languagePlaceholder}
            {...register('captions_language')}
          />
          {withName && (
            <Input
              label={t('captions_track_name', 'Captions track name (optional)')}
              maxLength={150}
              {...register('captions_name')}
            />
          )}
        </>
      )}
    </div>
  );
};
