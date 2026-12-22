import { Type } from 'class-transformer';
import { IsIn, IsOptional, IsTimeZone } from 'class-validator';

// The ages, in hours after the publication, the metrics of a post are kept at
export const metricHours = [6, 24, 72, 168, 672];

// The posts of a channel, or of all of them, at one age
export class ComparePostsDto {
  @IsOptional()
  @Type(() => Number)
  @IsIn(metricHours)
  hours?: number;
}

export class BestTimesDto {
  @IsOptional()
  @IsTimeZone()
  timezone?: string;
}
