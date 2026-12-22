import { z } from 'zod';
import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc';
import { metricHours } from '@gitroom/nestjs-libraries/dtos/analytics/post.metrics.dto';

dayjs.extend(utc);

// What the tools of the kept numbers of the posts share

export const hoursSchema = (byDefault: number) =>
  z
    .number()
    .refine((hours) => metricHours.includes(hours))
    .optional()
    .describe(
      `The age of the posts in hours: ${metricHours.join(
        ', '
      )}. Defaults to ${byDefault}`
    );

export const keptMetricSchema = z.object({
  key: z.string().optional().describe('The machine-readable metric name'),
  label: z.string(),
  value: z.number(),
  average: z.boolean().optional().describe('The value is a percentage'),
  ratio: z
    .boolean()
    .optional()
    .describe('The value is a 0-1 ratio (0.15 is 15%)'),
});

export const curveSchema = z
  .array(z.object({ position: z.number(), value: z.number() }))
  .describe(
    'The share of the viewers still watching along the video, position is 0 to 1 of its length'
  );

export const waitingSchema = z
  .boolean()
  .describe(
    'The platform is days late with some of the numbers (watch time, thumbnail clicks...), they are added later'
  );

export const utcDate = (date: Date) =>
  dayjs(date).utc().format('YYYY-MM-DDTHH:mm:ss');
