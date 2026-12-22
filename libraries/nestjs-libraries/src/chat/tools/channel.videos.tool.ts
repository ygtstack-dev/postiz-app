import { AgentToolInterface } from '@gitroom/nestjs-libraries/chat/agent.tool.interface';
import { createTool } from '@mastra/core/tools';
import { z } from 'zod';
import { HttpException, Injectable } from '@nestjs/common';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import { checkAuth } from '@gitroom/nestjs-libraries/chat/auth.context';

@Injectable()
export class ChannelVideosTool implements AgentToolInterface {
  constructor(private _integrationService: IntegrationService) {}
  name = 'channelVideosTool';
  assistantOnly = true;

  run() {
    const count = z.number().nullable();

    return createTool({
      id: 'channelVideosTool',
      mcp: {
        annotations: {
          title: 'Channel Videos',
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: true,
        },
      },
      description: `
List the videos a channel published in the last days with their numbers so far, also the ones that were not posted with Postiz.
Pass the channel "id" from the integrationList tool. Not every platform can list its videos, the result contains output.errors then.
The list is loaded from the platform and kept for up to an hour.
`,
      inputSchema: z.object({
        id: z.string().describe('The "id" of the channel'),
        days: z
          .number()
          .int()
          .min(1)
          .max(365)
          .optional()
          .describe('How many days back to load. Defaults to 30'),
      }),
      outputSchema: z.object({
        output: z
          .object({
            videos: z.array(
              z.object({
                id: z.string().describe('The id on the platform'),
                title: z.string(),
                create_time: z.string().nullable(),
                duration: count.describe('Seconds'),
                share_url: z.string().nullable(),
                cover_image_url: z.string().nullable(),
                view_count: count,
                like_count: count,
                comment_count: count,
                share_count: count,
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
          return {
            output: {
              videos: await this._integrationService.channelVideos(
                organizationId,
                inputData.id,
                inputData.days || 30
              ),
            },
          };
        } catch (err) {
          if (err instanceof HttpException) {
            return { output: { errors: err.message } };
          }
          throw err;
        }
      },
    });
  }
}
