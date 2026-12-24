import { IsBoolean, IsOptional } from 'class-validator';
import { JSONSchema } from 'class-validator-jsonschema';

export class TelegramDto {
  @IsOptional()
  @IsBoolean()
  @JSONSchema({
    description:
      'Sends the images and videos as files of up to 50 MB, in their original quality. Without it Telegram makes images smaller and takes them up to 10 MB',
  })
  send_as_file?: boolean;
}
