import {
  IsDateString,
  IsDefined,
  IsOptional,
  IsTimeZone,
  Matches,
} from 'class-validator';

export class UpdatePostDateDto {
  @IsDefined()
  // weeks and days of a year are dates too, but nothing here can read them
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}($|[T ]\d{2}:\d{2})/)
  date: string;

  // empty means the date is in UTC
  @IsOptional()
  @IsTimeZone()
  timezone?: string;
}
