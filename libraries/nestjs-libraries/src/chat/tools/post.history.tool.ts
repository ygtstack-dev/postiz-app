import { AgentToolInterface } from '@gitroom/nestjs-libraries/chat/agent.tool.interface';
import { createTool } from '@mastra/core/tools';
import { z } from 'zod';
import { Injectable } from '@nestjs/common';
import { PostMetricsService } from '@gitroom/nestjs-libraries/database/prisma/post-metrics/post-metrics.service';
import { checkAuth } from '@gitroom/nestjs-libraries/chat/auth.context';
import {
  curveSchema,
  keptMetricSchema,
  utcDate,
  waitingSchema,
} from '@gitroom/nestjs-libraries/chat/tools/kept.metrics.schema';

@Injectable()
export class PostHistoryTool implements AgentToolInterface {
  constructor(private _postMetricsService: PostMetricsService) {}
  name = 'postHistoryTool';
  optionalOnSelfHosted = true;

  run() {
    return createTool({
      id: 'postHistoryTool',
      mcp: {
        annotations: {
          title: 'Post Growth',
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
      },
      description: `
Show how the numbers of one published post grew: what they were 6 hours, 1 day, 3 days, 7 days and 28 days after it was published, with where the viewers of a video leave.
Find the post first (list your posts) and pass its "id" here.
An empty list means the post was not found or reached none of these ages since the numbers are kept.
`,
      inputSchema: z.object({
        id: z.string().describe('The "id" of the post'),
      }),
      outputSchema: z.object({
        output: z.object({
          ages: z.array(
            z.object({
              hours: z.number().describe('The age of the post'),
              capturedAt: z.string().describe('UTC time'),
              waiting: waitingSchema,
              metrics: z.array(
                keptMetricSchema.extend({
                  curve: curveSchema.optional(),
                  seconds: z
                    .number()
                    .optional()
                    .describe('The length of the video of the curve'),
                })
              ),
            })
          ),
        }),
      }),
      execute: async (inputData, context) => {
        checkAuth(inputData, context);
        const organizationId = JSON.parse(
          (context?.requestContext as any)?.get('organization') as string
        ).id;

        return {
          output: {
            ages: (
              await this._postMetricsService.history(
                organizationId,
                inputData.id
              )
            ).map((age) => ({ ...age, capturedAt: utcDate(age.capturedAt) })),
          },
        };
      },
    });
  }
}
