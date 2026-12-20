import {
  continueAsNew,
  proxyActivities,
  sleep,
  workflowInfo,
} from '@temporalio/workflow';
import type { MediaActivity } from '@gitroom/orchestrator/activities/media.activity';

const { cleanupPublishedMedia } = proxyActivities<MediaActivity>({
  startToCloseTimeout: '30 minute',
  retry: {
    maximumAttempts: 3,
    backoffCoefficient: 1,
    initialInterval: '2 minutes',
  },
});

// Daily: the files of published posts are deleted for the organizations that
// turned the media cleanup on in their settings
export async function mediaCleanupWorkflow() {
  let loops = 0;
  while (true) {
    // one page of organizations an activity, a failed day is tried the next
    try {
      let cursor: string | null = null;
      do {
        cursor = await cleanupPublishedMedia({
          cursor: cursor || undefined,
        });
      } while (cursor);
    } catch (err) {
      /** the next day **/
    }

    await sleep('1 day');

    // keep the history small
    if (++loops >= 30 || workflowInfo().continueAsNewSuggested) {
      return await continueAsNew<typeof mediaCleanupWorkflow>();
    }
  }
}
