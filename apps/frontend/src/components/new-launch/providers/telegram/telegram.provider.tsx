'use client';

import {
  PostComment,
  withProvider,
} from '@gitroom/frontend/components/new-launch/providers/high.order.provider';
import { Checkbox } from '@gitroom/react/form/checkbox';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { useSettings } from '@gitroom/frontend/components/launches/helpers/use.values';
import { TelegramDto } from '@gitroom/nestjs-libraries/dtos/posts/providers-settings/telegram.dto';

const TelegramSettings = () => {
  const t = useT();
  const { register } = useSettings();

  return (
    <div className="flex flex-col gap-[6px] mb-[20px]">
      <Checkbox
        label={t('telegram_send_as_file', 'Send as file')}
        {...register('send_as_file')}
      />
      <div className="text-[12px] opacity-70">
        {t(
          'telegram_send_as_file_note',
          'Images and videos arrive in their original quality, up to 50 MB each. Without it, Telegram makes images smaller and takes them up to 10 MB.'
        )}
      </div>
    </div>
  );
};

export default withProvider({
  postComment: PostComment.COMMENT,
  minimumCharacters: [],
  SettingsComponent: TelegramSettings,
  CustomPreviewComponent: undefined,
  dto: TelegramDto,
  maximumCharacters: 4096,
});
