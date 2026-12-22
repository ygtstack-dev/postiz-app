import {
  ArrayMaxSize,
  IsArray,
  IsDefined,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

const languageCode = /^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})*$/;

export class VideoCaptionsDto {
  @Matches(languageCode)
  language: string;
}

export class TranslateVideoDto {
  @Matches(languageCode)
  language: string;

  @Matches(languageCode)
  from: string;

  @IsDefined()
  @IsString()
  @MaxLength(500)
  title: string;

  // what the platform takes, as GET /posts/:id/languages gives it
  @IsInt()
  @Min(1)
  @Max(500)
  maxTitle: number;

  @IsDefined()
  @IsString()
  @MaxLength(10000)
  description: string;

  // the captions come in parts: more lines take longer than a request may
  @IsArray()
  @ArrayMaxSize(25)
  @IsString({ each: true })
  @MaxLength(1000, { each: true })
  lines: string[];
}

export class AddVideoLanguageDto {
  @Matches(languageCode)
  language: string;

  // the language of the texts the video has
  @Matches(languageCode)
  from: string;

  @IsDefined()
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  title: string;

  @IsDefined()
  @IsString()
  @MaxLength(10000)
  description: string;

  @IsOptional()
  @IsString()
  @MaxLength(500_000)
  @Matches(/-->/, {
    message: 'Captions must be the text of an SRT file, with timings',
  })
  captions?: string;
}
