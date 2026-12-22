import { IsDateString, IsDefined, Matches } from 'class-validator';

export class ChangePostDateDto {
  @IsDefined()
  // weeks and days of a year are dates too, but nothing here can read them
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/)
  date: string;
}
