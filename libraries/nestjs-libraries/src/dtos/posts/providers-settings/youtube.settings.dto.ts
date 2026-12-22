import {
  IsByteLength,
  IsArray,
  IsBoolean,
  IsDefined,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
  MinLength,
  registerDecorator,
  Validate,
  ValidateIf,
  ValidateNested,
  ValidationArguments,
  ValidationOptions,
  ValidatorConstraint,
  ValidatorConstraintInterface,
} from 'class-validator';
import { MediaDto } from '@gitroom/nestjs-libraries/dtos/media/media.dto';
import { Type } from 'class-transformer';
import { JSONSchema } from 'class-validator-jsonschema';

// YouTube caps the combined length of all tags at 500 characters.
// Tags containing whitespace are wrapped in quotes by YouTube, which adds
// two extra characters per tag toward that limit.
export const YOUTUBE_TAGS_MAX_LENGTH = 500;

const YOUTUBE_LANGUAGE = /^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})*$/;

export const YOUTUBE_CATEGORIES = [
  { value: '1', label: 'Film & Animation' },
  { value: '2', label: 'Autos & Vehicles' },
  { value: '10', label: 'Music' },
  { value: '15', label: 'Pets & Animals' },
  { value: '17', label: 'Sports' },
  { value: '19', label: 'Travel & Events' },
  { value: '20', label: 'Gaming' },
  { value: '22', label: 'People & Blogs' },
  { value: '23', label: 'Comedy' },
  { value: '24', label: 'Entertainment' },
  { value: '25', label: 'News & Politics' },
  { value: '26', label: 'Howto & Style' },
  { value: '27', label: 'Education' },
  { value: '28', label: 'Science & Technology' },
  { value: '29', label: 'Nonprofits & Activism' },
];

export function getYoutubeTagsLength(tags: YoutubeTagsSettings[]): number {
  return (tags ?? []).reduce((total, tag) => {
    const label = tag?.label ?? '';
    return total + label.length + (/\s/.test(label) ? 2 : 0);
  }, 0);
}

@ValidatorConstraint({ name: 'IsYoutubeTagsLength', async: false })
export class IsYoutubeTagsLengthConstraint
  implements ValidatorConstraintInterface
{
  validate(value: unknown, _args: ValidationArguments): boolean {
    if (!Array.isArray(value)) {
      return true;
    }
    return getYoutubeTagsLength(value) <= YOUTUBE_TAGS_MAX_LENGTH;
  }

  defaultMessage(_args: ValidationArguments): string {
    return `The maximum allowed is ${YOUTUBE_TAGS_MAX_LENGTH} characters in total for all tags.`;
  }
}

export function IsYoutubeTagsLength(validationOptions?: ValidationOptions) {
  return function (object: object, propertyName: string) {
    registerDecorator({
      target: object.constructor,
      propertyName,
      options: validationOptions,
      validator: IsYoutubeTagsLengthConstraint,
    });
  };
}

@ValidatorConstraint({ name: 'youtubeTakesComments', async: false })
class TakesYoutubeCommentsConstraint implements ValidatorConstraintInterface {
  validate(_value: unknown, args: ValidationArguments): boolean {
    const { type, selfDeclaredMadeForKids } = args.object as YoutubeSettingsDto;
    return type !== 'private' && selfDeclaredMadeForKids !== 'yes';
  }

  defaultMessage(_args: ValidationArguments): string {
    return 'YouTube takes no comments on a private video or one made for kids.';
  }
}

export class YoutubeTagsSettings {
  @IsString()
  value: string;

  @IsString()
  label: string;
}

export class YoutubeSettingsDto {
  // YouTube's own limits only (title 1-100 characters), the Required Minimum
  // Functionality does not allow more
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  @IsDefined()
  title: string;

  @IsIn(['public', 'private', 'unlisted'])
  @IsDefined()
  type: string;

  @IsIn(['yes', 'no'])
  @IsOptional()
  selfDeclaredMadeForKids: 'no' | 'yes';

  @IsOptional()
  @ValidateNested()
  @Type(() => MediaDto)
  thumbnail?: MediaDto;

  @IsArray()
  @IsOptional()
  @ValidateNested({ each: true })
  @IsYoutubeTagsLength()
  @Type(() => YoutubeTagsSettings)
  tags: YoutubeTagsSettings[];

  @IsOptional()
  @IsBoolean()
  @JSONSchema({
    description:
      'Discloses that the video has realistic altered or AI generated content (YouTube shows its altered or synthetic content label). YouTube asks for it only when the content looks realistic, not for animation or clearly unrealistic content.',
  })
  made_with_ai?: boolean;

  @IsOptional()
  @ValidateIf((p) => !!p.categoryId)
  @Matches(/^\d+$/)
  @JSONSchema({
    description:
      'YouTube video category id (for example "1" for Film & Animation, "27" for Education). Left to YouTube when empty',
  })
  categoryId?: string;

  @IsOptional()
  @ValidateIf((p) => !!p.defaultLanguage)
  @Matches(YOUTUBE_LANGUAGE)
  @JSONSchema({
    description:
      'Language of the title and description, as a BCP-47 code (for example "tr" or "en-US")',
  })
  defaultLanguage?: string;

  @IsOptional()
  @ValidateIf((p) => !!p.defaultAudioLanguage)
  @Matches(YOUTUBE_LANGUAGE)
  @JSONSchema({
    description:
      'Language spoken in the video, as a BCP-47 code (for example "tr" or "en-US")',
  })
  defaultAudioLanguage?: string;

  @IsOptional()
  @IsBoolean()
  @JSONSchema({
    description:
      'Notifies the channel subscribers about the new video. Defaults to true',
  })
  notifySubscribers?: boolean;

  @IsOptional()
  @IsBoolean()
  @JSONSchema({
    description:
      'Declares that the video contains paid product placement. Sent with every upload, defaults to false',
  })
  hasPaidProductPlacement?: boolean;

  @IsOptional()
  @IsBoolean()
  @JSONSchema({
    description:
      'Allows the video to be embedded on other websites. Left to YouTube (allowed) when empty',
  })
  embeddable?: boolean;

  @IsOptional()
  @IsString()
  @JSONSchema({
    description:
      'Id of one of the channel playlists (from the "playlists" tool) to add the video to once it is uploaded. A failure to add it does not fail the post',
  })
  playlistId?: string;

  @IsOptional()
  @ValidateIf((p) => !!p.playlistId)
  @IsInt()
  @Min(0)
  @JSONSchema({
    description:
      'Zero-based position of the video in the playlist. Added at the end when empty',
  })
  playlistPosition?: number;

  @IsOptional()
  @ValidateIf((p) => !!p.captions)
  @IsString()
  // every step of a long upload stores them again in the publish workflow, that
  // Temporal ends at 50 MB: the post would stay queued and go out twice
  @IsByteLength(0, 120 * 1024, {
    message:
      'Captions can have up to 120 KB, a larger file can be added once the video is published',
  })
  @Matches(/-->/, {
    message: 'Captions must be the text of an SRT file, with timings',
  })
  @JSONSchema({
    description:
      'Subtitles of the video: the plain UTF-8 text of an SRT file of up to 120 KB. Added as a published caption track once the video is uploaded (450 quota units), unless the language already has one. A failure to add it does not fail the post',
  })
  captions?: string;

  @ValidateIf((p) => !!p.captions)
  @IsDefined()
  @Matches(YOUTUBE_LANGUAGE)
  @JSONSchema({
    description:
      'Language of the captions, as a BCP-47 code (for example "tr"). Required with captions',
  })
  captions_language?: string;

  @IsOptional()
  @ValidateIf((p) => !!p.captions)
  @IsString()
  @MaxLength(150)
  @JSONSchema({
    description:
      'Name of the caption track shown to viewers next to its language. Empty by default',
  })
  captions_name?: string;

  @IsOptional()
  // without a playlist it is not used, and its field is hidden
  @ValidateIf((p) => !!p.playlistId && !!p.next_video_label)
  @IsString()
  @MaxLength(100)
  // YouTube refuses the two characters in a description
  @Matches(/^[^<>\r\n]*$/, {
    message: 'The text of the link cannot contain <, > or a line break.',
  })
  @JSONSchema({
    description:
      'Text before the link to this video (for example "Next episode"), added to the description of the public video published before it in the playlist of playlistId. Nothing is added when empty, without a playlist or when this video is not public. A failure to add it does not fail the post',
  })
  next_video_label?: string;

  @IsOptional()
  @ValidateIf((p) => !!p.first_comment)
  @IsString()
  // YouTube takes 10,000, but it travels with the post through the publish workflow
  @MaxLength(2000)
  @Validate(TakesYoutubeCommentsConstraint)
  @JSONSchema({
    description:
      'Comment the channel writes under the video once it is uploaded. Not for a private video or one made for kids, YouTube takes no comments there. A failure to write it does not fail the post',
  })
  first_comment?: string;
}
