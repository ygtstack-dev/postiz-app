'use client';

import { FC, useMemo } from 'react';
import {
  PostComment,
  withProvider,
} from '@gitroom/frontend/components/new-launch/providers/high.order.provider';
import {
  YoutubeSettingsDto,
  YOUTUBE_CATEGORIES,
} from '@gitroom/nestjs-libraries/dtos/posts/providers-settings/youtube.settings.dto';
import { useSettings } from '@gitroom/frontend/components/launches/helpers/use.values';
import { Input } from '@gitroom/react/form/input';
import { Textarea } from '@gitroom/react/form/textarea';
import { MediumTags } from '@gitroom/frontend/components/new-launch/providers/medium/medium.tags';
import { useWatch } from 'react-hook-form';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { Select } from '@gitroom/react/form/select';
import { Checkbox } from '@gitroom/react/form/checkbox';
import { YoutubePreview } from '@gitroom/frontend/components/new-launch/providers/youtube/youtube.preview';
import { useIntegration } from '@gitroom/frontend/components/launches/helpers/use.integration';
import { stripHtmlValidation } from '@gitroom/helpers/utils/strip.html.validation';
import { YoutubePlaylist } from '@gitroom/frontend/components/new-launch/providers/youtube/youtube.playlist';
import { SrtCaptions } from '@gitroom/frontend/components/new-launch/providers/captions/srt.captions';
const YoutubeSettings: FC = () => {
  const t = useT();
  const type = [
    {
      label: t('youtube_privacy_public', 'Public'),
      value: 'public',
    },
    {
      label: t('youtube_privacy_private', 'Private'),
      value: 'private',
    },
    {
      label: t('youtube_privacy_unlisted', 'Unlisted'),
      value: 'unlisted',
    },
  ];
  const madeForKids = [
    {
      label: t('no', 'No'),
      value: 'no',
    },
    {
      label: t('yes', 'Yes'),
      value: 'yes',
    },
  ];
  const { register, control, setValue } = useSettings();
  const { value } = useIntegration();
  // the thumbnail is set from the media settings now, older posts may still
  // carry one here, and it wins over the media thumbnail
  const thumbnail = useWatch({ control, name: 'thumbnail' });
  const playlistId = useWatch({ control, name: 'playlistId' });
  // the post text is the video description (snippet.description), cleaned
  // the same way as when it is posted
  const description = useMemo(() => {
    const content = value?.[0]?.content || '';
    return stripHtmlValidation(
      'normal',
      content,
      true,
      false,
      !/<\/?[a-z][\s\S]*>/i.test(content)
    ).trim();
  }, [value]);
  return (
    <div className="flex flex-col">
      <Input
        label={t('label_title', 'Title')}
        {...register('title')}
        maxLength={100}
      />
      <div className="flex flex-col gap-[6px] mb-[18px]">
        <div className="text-[14px]">
          {t('label_description', 'Description')}
        </div>
        {!!description && (
          <div
            dir="auto"
            className="bg-newBgColorInner border-newTableBorder border rounded-[8px] px-[16px] py-[10px] text-[14px] text-textColor whitespace-pre-line break-words line-clamp-3"
          >
            {description}
          </div>
        )}
        <div className="text-[12px] opacity-70">
          {t(
            'youtube_description_is_post_text',
            'Your post text is the video description. Edit it in the editor.'
          )}
        </div>
      </div>
      <Select
        label={t('label_privacy_status', 'Privacy Status')}
        {...register('type', {
          value: 'public',
        })}
      >
        {type.map((t) => (
          <option key={t.value} value={t.value}>
            {t.label}
          </option>
        ))}
      </Select>
      <Select
        label={t('youtube_made_for_kids', 'Made for kids')}
        {...register('selfDeclaredMadeForKids', {
          value: 'no',
        })}
      >
        {madeForKids.map((t) => (
          <option key={t.value} value={t.value}>
            {t.label}
          </option>
        ))}
      </Select>
      <MediumTags label={t('label_tags', 'Tags')} {...register('tags')} />
      <Select
        label={t('youtube_category', 'Category')}
        {...register('categoryId')}
      >
        <option value="">{t('youtube_category_default', 'Default')}</option>
        {YOUTUBE_CATEGORIES.map((category) => (
          <option key={category.value} value={category.value}>
            {t(`youtube_category_${category.value}`, category.label)}
          </option>
        ))}
      </Select>
      <Input
        label={t('youtube_default_language', 'Title and description language')}
        placeholder="tr"
        {...register('defaultLanguage')}
      />
      <Input
        label={t('youtube_audio_language', 'Video audio language')}
        placeholder="tr"
        {...register('defaultAudioLanguage')}
      />
      <YoutubePlaylist {...register('playlistId')} />
      {!!playlistId && (
        <Input
          label={t(
            'youtube_playlist_position',
            'Position in the playlist (empty for the end)'
          )}
          type="number"
          min={0}
          {...register('playlistPosition', {
            setValueAs: (v) =>
              v === '' || v === null || v === undefined ? undefined : Number(v),
          })}
        />
      )}
      {!!playlistId && (
        <div className="flex flex-col gap-[6px]">
          <div className="text-[14px]">
            {t(
              'youtube_next_video_label',
              'Text of the link in the previous video of the playlist'
            )}
          </div>
          <div className="text-[12px] opacity-70">
            {t(
              'youtube_next_video_note',
              'When this video is out, a link to it is added to the description of the public video before it, for example "Next episode: https://youtu.be/...". Only for public videos. Leave it empty to add nothing.'
            )}
          </div>
          <Input
            label=""
            placeholder={t('youtube_next_video_placeholder', 'Next episode')}
            maxLength={100}
            {...register('next_video_label')}
          />
        </div>
      )}
      <div className="flex flex-col gap-[6px]">
        <div className="text-[14px]">
          {t('youtube_first_comment', 'First comment')}
        </div>
        <div className="text-[12px] opacity-70">
          {t(
            'youtube_first_comment_note',
            'The channel writes it under the video once it is uploaded. Not for private videos or videos made for kids. YouTube lets you pin it only on its own pages.'
          )}
        </div>
        <Textarea
          label=""
          className="!min-h-[90px]"
          maxLength={2000}
          {...register('first_comment')}
        />
      </div>
      <SrtCaptions languagePlaceholder="tr" withName />
      <div className="flex flex-col gap-[18px]">
        <Checkbox
          label={t('youtube_notify_subscribers', 'Notify subscribers')}
          {...register('notifySubscribers', {
            value: true,
          })}
        />
        <Checkbox
          label={t(
            'youtube_paid_product_placement',
            'Contains paid product placement'
          )}
          {...register('hasPaidProductPlacement', {
            value: false,
          })}
        />
        <Checkbox
          label={t('youtube_embeddable', 'Allow embedding')}
          {...register('embeddable', {
            value: true,
          })}
        />
      </div>
      <div className="mt-[18px]">
        <Checkbox
          label={t(
            'youtube_made_with_ai',
            'Made with AI (realistic altered or synthetic content)'
          )}
          {...register('made_with_ai')}
        />
      </div>
      {!!thumbnail?.path && (
        <div className="mt-[20px] flex items-center gap-[10px] text-[12px]">
          <div className="flex-1">
            {t(
              'youtube_thumbnail_overrides_media',
              'This post has a YouTube-specific thumbnail, which overrides the thumbnail set in the media settings.'
            )}
          </div>
          <div
            onClick={() =>
              setValue('thumbnail', undefined, { shouldDirty: true })
            }
            className="cursor-pointer text-[#FF3F3F] font-[600]"
          >
            {t('remove', 'Remove')}
          </div>
        </div>
      )}
    </div>
  );
};
export default withProvider({
  postComment: PostComment.COMMENT,
  comments: false,
  minimumCharacters: [],
  SettingsComponent: YoutubeSettings,
  CustomPreviewComponent: YoutubePreview,
  dto: YoutubeSettingsDto,
  maximumCharacters: 5000,
  defaultSettings: { notifySubscribers: true, embeddable: true },
});
