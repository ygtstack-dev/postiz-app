import {
  IsBoolean,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  Min,
} from 'class-validator';

export class ChatNotificationsDto {
  // without a channel nothing is sent
  @IsOptional()
  @IsString()
  channel?: string | null;

  @IsBoolean()
  report: boolean;

  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/)
  time: string;

  @IsBoolean()
  takeoff: boolean;

  // how many times the usual views are a takeoff
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(1.5)
  @Max(10)
  factor: number;

  @IsBoolean()
  slowStart: boolean;

  @IsBoolean()
  emptyDays: boolean;

  @IsBoolean()
  problems: boolean;
}
