import { AgentToolInterface } from '@gitroom/nestjs-libraries/chat/agent.tool.interface';
import { createTool } from '@mastra/core/tools';
import { z } from 'zod';
import { HttpException, Injectable } from '@nestjs/common';
import { PostMetricsService } from '@gitroom/nestjs-libraries/database/prisma/post-metrics/post-metrics.service';
import { checkAuth } from '@gitroom/nestjs-libraries/chat/auth.context';
import {
  curveSchema,
  hoursSchema,
  keptMetricSchema,
  utcDate,
  waitingSchema,
} from '@gitroom/nestjs-libraries/chat/tools/kept.metrics.schema';

@Injectable()
export class PostsCompareTool implements AgentToolInterface {
  constructor(private _postMetricsService: PostMetricsService) {}
  name = 'postsCompareTool';
  optionalOnSelfHosted = true;

  run() {
    return createTool({
      id: 'postsCompareTool',
      mcp: {
        annotations: {
          title: 'Compare Posts',
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
      },
      description: `
Compare the posts of one channel at the same age, so a new post is compared fairly with an old one (for example every post as it was 24 hours after it was published).
Returns the median of every metric and the posts, newest first. Get the "id" of the channel from the list of channels.
The numbers are kept when a post reaches an age: an empty list means no post reached it since then.
`,
      inputSchema: z.object({
        id: z.string().describe('The "id" of the channel'),
        hours: hoursSchema(24),
      }),
      outputSchema: z.object({
        output: z
          .object({
            hours: z.number(),
            medians: z.array(keptMetricSchema),
            medianRetention: curveSchema,
            posts: z.array(
              z.object({
                id: z.string(),
                content: z.string(),
                publishDate: z.string().describe('UTC time'),
                releaseURL: z.string(),
                waiting: waitingSchema,
                metrics: z.array(keptMetricSchema),
              })
            ),
          })
          .or(z.object({ errors: z.string() })),
      }),
      execute: async (inputData, context) => {
        checkAuth(inputData, context);
        const organizationId = JSON.parse(
          (context?.requestContext as any)?.get('organization') as string
        ).id;

        try {
          const { hours, medians, posts, retention } =
            await this._postMetricsService.compare(
              organizationId,
              inputData.id,
              inputData.hours || 24
            );
          return {
            output: {
              hours,
              medians,
              medianRetention: retention.median,
              posts: posts.map((post) => ({
                id: post.id,
                content: post.content,
                publishDate: utcDate(post.publishDate),
                releaseURL: post.releaseURL || '',
                waiting: post.waiting,
                metrics: post.metrics,
              })),
            },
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
