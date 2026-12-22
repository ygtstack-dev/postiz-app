import { AgentToolInterface } from '@gitroom/nestjs-libraries/chat/agent.tool.interface';
import { createTool } from '@mastra/core/tools';
import { z } from 'zod';
import { Injectable } from '@nestjs/common';
import { PostMetricsService } from '@gitroom/nestjs-libraries/database/prisma/post-metrics/post-metrics.service';
import { checkAuth } from '@gitroom/nestjs-libraries/chat/auth.context';
import {
  hoursSchema,
  keptMetricSchema,
  utcDate,
  waitingSchema,
} from '@gitroom/nestjs-libraries/chat/tools/kept.metrics.schema';

@Injectable()
export class PostsScorecardTool implements AgentToolInterface {
  constructor(private _postMetricsService: PostMetricsService) {}
  name = 'postsScorecardTool';
  optionalOnSelfHosted = true;

  run() {
    const count = z
      .number()
      .nullable()
      .describe('null when no channel has the number');

    return createTool({
      id: 'postsScorecardTool',
      mcp: {
        annotations: {
          title: 'Scorecard',
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
      },
      description: `
Show how the latest posts (for example the episodes of a show) did over all the channels together, at the same age, newest first.
A post created for several channels at once is one entry, with its totals and each channel. Posts that were scheduled one by one, as an assistant does it, are an entry for each channel: put those with the same title or text together for the user. "score" compares its views with what is usual for the same channels: 1 is usual, 2 is twice as many, null when there are too few posts to tell.
Use it to answer which episode did best or how the week went.
`,
      inputSchema: z.object({
        hours: hoursSchema(168),
      }),
      outputSchema: z.object({
        output: z.object({
          hours: z.number(),
          episodes: z.array(
            z.object({
              title: z.string(),
              publishDate: z.string().describe('UTC time'),
              score: z.number().nullable(),
              totals: z.object({
                views: count,
                likes: count,
                comments: count,
                shares: count,
              }),
              channels: z.array(
                z.object({
                  postId: z.string(),
                  name: z.string(),
                  platform: z.string(),
                  releaseURL: z.string(),
                  views: count,
                  score: z.number().nullable(),
                  waiting: waitingSchema,
                  metrics: z.array(keptMetricSchema),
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

        const { hours, episodes } = await this._postMetricsService.scorecard(
          organizationId,
          inputData.hours || 168
        );
        return {
          output: {
            hours,
            episodes: episodes.map((episode) => ({
              title: episode.title,
              publishDate: utcDate(episode.publishDate),
              score: episode.score,
              totals: episode.totals,
              channels: episode.channels.map((channel) => ({
                postId: channel.postId,
                name: channel.integration.name,
                platform: channel.integration.providerIdentifier,
                releaseURL: channel.releaseURL || '',
                views: channel.views,
                score: channel.score,
                waiting: channel.waiting,
                metrics: channel.metrics,
              })),
            })),
          },
        };
      },
    });
  }
}
