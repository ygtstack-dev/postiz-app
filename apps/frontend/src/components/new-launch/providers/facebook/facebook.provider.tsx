'use client';

import {
  PostComment,
  withProvider,
} from '@gitroom/frontend/components/new-launch/providers/high.order.provider';
import {
  FacebookDto,
  FACEBOOK_PRESETS,
} from '@gitroom/nestjs-libraries/dtos/posts/providers-settings/facebook.dto';
import { getPresetBackground } from '@gitroom/frontend/components/new-launch/providers/facebook/facebook.background';
import { Input } from '@gitroom/react/form/input';
import { Select } from '@gitroom/react/form/select';
import { Checkbox } from '@gitroom/react/form/checkbox';
import { useSettings } from '@gitroom/frontend/components/launches/helpers/use.values';
import { useIntegration } from '@gitroom/frontend/components/launches/helpers/use.integration';
import { FacebookPreview } from '@gitroom/frontend/components/new-launch/providers/facebook/facebook.preview';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { useEffect } from 'react';
import { SrtCaptions } from '@gitroom/frontend/components/new-launch/providers/captions/srt.captions';
import {
  AutoLinkPreviewNote,
  useAutoLinkPreviewUrl,
} from '@gitroom/frontend/components/new-launch/providers/link.preview.card';

export const FacebookSettings = () => {
  const t = useT();
  const postType = [
    {
      value: 'post',
      label: t('post', 'Post'),
    },
    {
      value: 'story',
      label: t('story', 'Story'),
    },
  ];
  const reelsMode = [
    {
      value: 'auto',
      label: t(
        'facebook_reels_mode_auto',
        'Auto (Reel up to 90 seconds, Page video when longer)'
      ),
    },
    {
      value: 'videos',
      label: t('facebook_reels_mode_videos', 'Page video'),
    },
  ];
  const { register, watch, setValue } = useSettings();
  const { value } = useIntegration();
  const postCurrentType = watch('post_type');
  const preset = watch('text_format_preset_id');
  const autoLink = useAutoLinkPreviewUrl(postCurrentType !== 'story');

  // Facebook background presets only render on text-only Page posts (no media).
  const hasMedia = !!value?.some((p) => !!p.image?.length);
  const presetAvailable = postCurrentType !== 'story' && !hasMedia;
  const selectedBg = getPresetBackground(preset);
  // captions stay when the video is replaced, they are checked with the post
  const captions = watch('captions');

  // Clear any selected background when it can no longer apply (story / media),
  // so a stray combination never reaches the provider.
  useEffect(() => {
    if (!presetAvailable && preset) {
      setValue('text_format_preset_id', '');
    }
  }, [presetAvailable, preset, setValue]);

  return (
    <>
      <div className="pt-[20px]">
        <Select
          label={t('label_post_type', 'Post Type')}
          {...register('post_type', {
            value: 'post',
          })}
        >
          <option value="">
            {t('select_post_type', 'Select Post Type...')}
          </option>
          {postType.map((item) => (
            <option key={item.value} value={item.value}>
              {item.label}
            </option>
          ))}
        </Select>
      </div>

      {postCurrentType !== 'story' && (
        <>
          <Input
            label={t(
              'link_preview_url',
              'Link preview URL (only for posts without media)'
            )}
            {...register('url')}
          />
          {autoLink && <AutoLinkPreviewNote />}
          <Input
            label={t(
              'facebook_video_title',
              'Video Title (only for video Post)'
            )}
            {...register('title')}
          />
          <Select
            label={t(
              'facebook_video_format',
              'Video Format (only for video Post)'
            )}
            hideErrors
            {...register('reels_mode', {
              value: 'auto',
            })}
          >
            {reelsMode.map((item) => (
              <option key={item.value} value={item.value}>
                {item.label}
              </option>
            ))}
          </Select>
          {(hasMedia || !!captions) && (
            <SrtCaptions languagePlaceholder="tr_TR" />
          )}
        </>
      )}

      <div className="mb-[18px]">
        <Checkbox
          label={t('label_made_with_ai', 'Made with AI')}
          {...register('made_with_ai')}
        />
      </div>

      {presetAvailable && (
        <>
          <Select
            label={t(
              'facebook_background',
              'Background (applies to text-only posts shorter than 130 characters, without a link preview URL)'
            )}
            hideErrors
            {...register('text_format_preset_id')}
            style={
              selectedBg
                ? { background: selectedBg.background, color: selectedBg.text }
                : undefined
            }
          >
            <option value="" style={{ background: '#ffffff', color: '#1c1e21' }}>
              {t('facebook_background_none', 'None (plain text)')}
            </option>
            {FACEBOOK_PRESETS.map((item) => {
              const bg = getPresetBackground(item.id);
              return (
                <option
                  key={item.id}
                  value={item.id}
                  style={
                    bg ? { background: bg.background, color: bg.text } : undefined
                  }
                >
                  {t(`facebook_background_${item.id}`, item.name)}
                </option>
              );
            })}
          </Select>
          <div className="text-[12px] opacity-70 mt-[8px]">
            {t(
              'facebook_background_note',
              'Unofficial list: the colors shown are approximate, an unsupported background is dropped (published as plain text)'
            )}
          </div>
        </>
      )}
    </>
  );
};

export default withProvider<FacebookDto>({
  postComment: PostComment.COMMENT,
  minimumCharacters: [],
  SettingsComponent: FacebookSettings,
  CustomPreviewComponent: FacebookPreview,
  dto: FacebookDto,
  maximumCharacters: 63206,
});
