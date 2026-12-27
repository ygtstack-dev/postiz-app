import { IsDefined, IsString, Matches } from 'class-validator';

export class VideoCoverParamsDto {
  @IsDefined()
  @IsString()
  id: string;

  @IsDefined()
  @Matches(/^[\w-]{1,200}$/)
  videoId: string;
}

export class VideoCoverDto {
  @IsDefined()
  @IsString()
  @Matches(/\.(png|jpe?g|gif|webp)$/i, {
    message: 'path must be the address of an image: .png, .jpg, .gif or .webp',
  })
  path: string;
}
