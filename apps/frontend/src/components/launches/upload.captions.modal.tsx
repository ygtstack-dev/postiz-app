'use client';

import React, { ChangeEvent, FC, useCallback, useState } from 'react';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { useModals } from '@gitroom/frontend/components/layout/new-modal';
import { useToaster } from '@gitroom/react/toaster/toaster';
import { Button } from '@gitroom/react/form/button';
import { Input } from '@gitroom/react/form/input';
import { readSrt } from '@gitroom/frontend/components/new-launch/providers/captions/srt.captions';

// Why a published video took no captions or languages, for the person
export const useCaptionsRefusal = () => {
  const t = useT();

  return useCallback(
    (status: number, answer: { code?: string; message?: string }) => {
      switch (answer.code) {
        case 'post_not_found':
          return t('post_not_found', 'Post not found');
        case 'captions_not_published':
          return t(
            'captions_not_published',
            'Captions can only be added to a published post'
          );
        case 'captions_not_video':
          return t('captions_not_video', 'This post has no video');
        case 'captions_not_supported':
          return t(
            'captions_not_supported',
            'This channel takes no caption files'
          );
        case 'languages_not_supported':
          return t(
            'languages_not_supported',
            'This channel takes no texts in other languages'
          );
        case 'languages_refused':
          return (
            t('channel_refused', 'The platform refused:') +
            ' ' +
            (answer.message || '')
          );
        case 'rate_limited':
          return t(
            'channel_rate_limited',
            'The platform limits the requests of this channel. Try again in a few minutes.'
          );
        case 'channel_not_found':
          return t(
            'captions_channel_not_found',
            'The channel of this post was not found'
          );
        case 'channel_unavailable':
          return t(
            'captions_channel_unavailable',
            'The channel is disabled or has to be reconnected first'
          );
        case 'captions_refused':
          return (
            t('captions_refused', 'The platform refused the captions:') +
            ' ' +
            (answer.message || '')
          );
        default:
          return status === 400
            ? t(
                'captions_invalid',
                'Choose an .srt file and write the language as a code such as tr or tr_TR'
              )
            : t('captions_upload_failed', 'The captions could not be uploaded');
      }
    },
    [t]
  );
};

export const UploadCaptionsModal: FC<{
  postId: string;
  language: string;
}> = ({ postId, language: defaultLanguage }) => {
  const t = useT();
  const fetch = useFetch();
  const modal = useModals();
  const toaster = useToaster();
  const refusal = useCaptionsRefusal();
  const [file, setFile] = useState<{ name: string; text: string } | null>(null);
  const [language, setLanguage] = useState(defaultLanguage);
  const [saving, setSaving] = useState(false);

  const loadFile = useCallback(async (event: ChangeEvent<HTMLInputElement>) => {
    const selected = event.target.files?.[0];
    event.target.value = '';
    if (!selected) {
      return;
    }
    setFile({ name: selected.name, text: await readSrt(selected) });
  }, []);

  const upload = useCallback(async () => {
    if (!file || !language.trim()) {
      return;
    }
    setSaving(true);
    try {
      const response = await fetch(`/posts/${postId}/captions`, {
        method: 'POST',
        body: JSON.stringify({
          captions: file.text,
          language: language.trim(),
        }),
      });
      const answer = await response.json().catch(() => ({}));
      if (!response.ok) {
        toaster.show(refusal(response.status, answer), 'warning');
        return;
      }
      if (answer.result === 'exists') {
        toaster.show(
          t(
            'captions_already_exist',
            'The video already has captions in this language, nothing was uploaded'
          ),
          'warning'
        );
      } else {
        toaster.show(t('captions_uploaded', 'Captions uploaded'), 'success');
      }
      modal.closeCurrent();
    } catch {
      toaster.show(
        t('captions_upload_failed', 'The captions could not be uploaded'),
        'warning'
      );
    } finally {
      setSaving(false);
    }
  }, [file, language, postId, fetch, toaster, refusal, t, modal]);

  return (
    <div className="flex flex-col gap-[16px]">
      <div className="text-[14px] text-textItemBlur">
        {t(
          'captions_upload_description',
          'Choose the .srt file of the video and its language. The captions are added to the video already published on the platform.'
        )}
      </div>
      <div className="flex items-center gap-[10px]">
        <label className="h-[40px] px-[16px] flex items-center cursor-pointer border-newTableBorder border rounded-[8px] text-[14px] hover:opacity-80 focus-within:border-newTextColor/60">
          {t('captions_choose_srt', 'Choose an .srt file')}
          <input
            type="file"
            accept=".srt"
            className="sr-only"
            onChange={loadFile}
          />
        </label>
        <div className="text-[14px] truncate">
          {file ? file.name : t('captions_no_file', 'No file chosen')}
        </div>
      </div>
      <Input
        name="language"
        disableForm={true}
        label={t('captions_language', 'Captions language')}
        placeholder={defaultLanguage}
        value={language}
        onChange={(event) => setLanguage(event.target.value)}
      />
      <div className="flex justify-end gap-[10px] pt-[8px] border-t border-tableBorder">
        <Button
          type="button"
          onClick={() => modal.closeCurrent()}
          secondary={true}
        >
          {t('cancel', 'Cancel')}
        </Button>
        <Button
          type="button"
          onClick={upload}
          disabled={!file || !language.trim() || saving}
          loading={saving}
        >
          {t('upload', 'Upload')}
        </Button>
      </div>
    </div>
  );
};
