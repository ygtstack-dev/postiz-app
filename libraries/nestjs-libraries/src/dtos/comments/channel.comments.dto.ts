import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDefined,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';

export class GetCommentsDto {
  // of all channels without it
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  integration?: string;
}

export class ReplyToCommentDto {
  // the ids of the platforms, a part of the address the reply is sent to
  @IsDefined()
  @Matches(/^(?!\.+$)[\w.-]{1,200}$/)
  commentId: string;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(1)
  @MaxLength(10000)
  message: string;

  // the replies of the channel the person saw under the comment
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @IsString({ each: true })
  @MaxLength(200, { each: true })
  seen?: string[];
}

export class HideCommentDto {
  @IsDefined()
  @Matches(/^(?!\.+$)[\w.-]{1,200}$/)
  commentId: string;

  @IsDefined()
  @IsBoolean()
  hidden: boolean;
}

export class DraftReplyDto {
  @IsBoolean()
  own: boolean;

  @IsDefined()
  @IsString()
  @MaxLength(10000)
  text: string;
}

export class DraftCommentDto extends DraftReplyDto {
  @IsDefined()
  @IsString()
  @MaxLength(200)
  id: string;

  @IsDefined()
  @IsString()
  @MaxLength(500)
  post: string;

  @IsArray()
  @ArrayMaxSize(10)
  @ValidateNested({ each: true })
  @Type(() => DraftReplyDto)
  replies: DraftReplyDto[];
}

export class DraftRepliesDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(10)
  @ValidateNested({ each: true })
  @Type(() => DraftCommentDto)
  comments: DraftCommentDto[];

  // how the replies should sound
  @IsOptional()
  @IsString()
  @MaxLength(500)
  tone?: string;
}
