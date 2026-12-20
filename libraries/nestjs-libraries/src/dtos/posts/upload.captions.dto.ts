import { IsDefined, IsString, Matches } from 'class-validator';

export class UploadCaptionsDto {
  @IsDefined()
  @IsString()
  @Matches(/-->/, {
    message: 'Captions must be the text of an SRT file, with timings',
  })
  captions: string;

  @IsDefined()
  @IsString()
  @Matches(/^[a-zA-Z]{2,3}([_-][a-zA-Z0-9]{2,8})*$/, {
    message: 'Use a language code such as tr, or a locale such as tr_TR',
  })
  language: string;
}
