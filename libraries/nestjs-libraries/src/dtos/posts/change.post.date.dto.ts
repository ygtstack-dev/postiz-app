import { IsDateString, IsDefined } from 'class-validator';

export class ChangePostDateDto {
  @IsDefined()
  @IsDateString()
  date: string;
}
