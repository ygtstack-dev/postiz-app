import {
  IsByteLength,
  IsDefined,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';

export class CaptionTextsDto {
  @IsDefined()
  @IsString()
  @MaxLength(100)
  integration: string;

  // as much as the captions of a post can have
  @IsDefined()
  @IsString()
  @IsByteLength(0, 120 * 1024)
  @Matches(/-->/, {
    message: 'Captions must be the text of an SRT file, with timings',
  })
  captions: string;

  // the present texts, empty when there are none
  @IsDefined()
  @IsString()
  @MaxLength(500)
  title: string;

  @IsDefined()
  @IsString()
  @MaxLength(10000)
  description: string;
}
