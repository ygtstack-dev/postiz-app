import { AgentToolInterface } from '@gitroom/nestjs-libraries/chat/agent.tool.interface';
import { createTool } from '@mastra/core/tools';
import { z } from 'zod';
import { HttpException, Injectable } from '@nestjs/common';
import { PostMetricsService } from '@gitroom/nestjs-libraries/database/prisma/post-metrics/post-metrics.service';
import { checkAuth } from '@gitroom/nestjs-libraries/chat/auth.context';

@Injectable()
export class BestTimesTool implements AgentToolInterface {
  constructor(private _postMetricsService: PostMetricsService) {}
  name = 'bestTimesTool';
  optionalOnSelfHosted = true;

  run() {
    const group = z.object({
      value: z.number(),
      posts: z.number(),
      median: z.number(),
    });

    return createTool({
      id: 'bestTimesTool',
      mcp: {
        annotations: {
          title: 'Best Times',
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
      },
      description: `
Show at what hours and on what weekdays the posts of one channel did best: the median views of their first 24 hours, the best first.
Get the "id" of the channel from the list of channels. When "missing" is not 0 there are too few posts to compare, tell the user how many more are needed instead of suggesting a time.
The subject of a post matters as much as its time, present the result as a hint.
`,
      inputSchema: z.object({
        id: z.string().describe('The "id" of the channel'),
        timezone: z
          .string()
          .refine((zone) => {
            try {
              return !!new Intl.DateTimeFormat('en', { timeZone: zone });
            } catch (err) {
              return false;
            }
          }, 'Not an IANA time zone')
          .optional()
          .describe(
            'The IANA time zone of the hours, for example Europe/Istanbul. Defaults to UTC'
          ),
      }),
      outputSchema: z.object({
        output: z
          .object({
            posts: z.number().describe('How many posts were compared'),
            missing: z
              .number()
              .describe('How many posts are missing for a comparison'),
            median: z.number(),
            hours: z.array(group).describe('value is the hour, 0 to 23'),
            weekdays: z.array(group).describe('value is the day, 0 is Sunday'),
          })
          .or(z.object({ errors: z.string() })),
      }),
      execute: async (inputData, context) => {
        checkAuth(inputData, context);
        const organizationId = JSON.parse(
          (context?.requestContext as any)?.get('organization') as string
        ).id;

        try {
          return {
            output: await this._postMetricsService.bestTimes(
              organizationId,
              inputData.id,
              inputData.timezone || 'UTC'
            ),
          };
        } catch (err) {
          if (err instanceof HttpException && err.getStatus() === 404) {
            return { output: { errors: 'Channel not found' } };
          }
          throw err;
        }
      },
    });
  }
}
