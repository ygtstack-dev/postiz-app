import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { Transform } from 'class-transformer';
import { claudeProvider } from '@gitroom/nestjs-libraries/chat/claude.provider';

export class AiSettingsDto {
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(500)
  // it is sent as a header
  @Matches(/^[\x21-\x7e]+$/)
  apiKey?: string;

  @IsIn(claudeProvider.models.map((p) => p.id))
  model: string;

  // US dollars a month
  @IsInt()
  @Min(1)
  @Max(1000)
  monthlyLimit: number;
}
