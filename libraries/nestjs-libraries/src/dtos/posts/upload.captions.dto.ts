import {
  IsDefined,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';

export class UploadCaptionsDto {
  @IsDefined()
  @IsString()
  @MaxLength(500_000)
  @Matches(/-->/, {
    message: 'Captions must be the text of an SRT file, with timings',
  })
  captions: string;

  // left out: the captions language of the post, or the platform's first one
  @IsOptional()
  @IsString()
  @Matches(/^[a-zA-Z]{2,3}([_-][a-zA-Z0-9]{2,8})*$/, {
    message: 'Use a language code such as tr, or a locale such as tr_TR',
  })
  language?: string;
}
