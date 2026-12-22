import {
  IsInt,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
} from 'class-validator';

const SHA256 = /^[0-9a-f]{64}$/i;
const SHA256_MESSAGE = 'sha256 must be the SHA-256 of the bytes in hex';

export class ChunkedUploadDto {
  @IsInt()
  @Min(1)
  size: number;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  name?: string;
}

export class ChunkedUploadPartDto {
  @Matches(SHA256, { message: SHA256_MESSAGE })
  sha256: string;
}

export class CompleteChunkedUploadDto {
  @IsOptional()
  @Matches(SHA256, { message: SHA256_MESSAGE })
  sha256?: string;
}
