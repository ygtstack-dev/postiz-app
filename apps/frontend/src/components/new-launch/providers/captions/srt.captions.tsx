'use client';

import { ChangeEvent, FC, useCallback } from 'react';
import { useSettings } from '@gitroom/frontend/components/launches/helpers/use.values';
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
