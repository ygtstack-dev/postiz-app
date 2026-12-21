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

// mediaCleanupWorkflow looking every hour: an organization that turns the
// cleanup on is cleaned within the hour, then once a day (the activity skips
// the organizations cleaned in the last day)
export async function mediaCleanupWorkflowV2() {
  let loops = 0;
  while (true) {
    // one page of organizations an activity, a failed hour is tried the next
    try {
      let cursor: string | null = null;
      do {
        cursor = await cleanupPublishedMedia({
          cursor: cursor || undefined,
        });
      } while (cursor);
    } catch (err) {
      /** the next hour **/
    }

    await sleep('1 hour');

    // keep the history small
    if (++loops >= 24 * 7 || workflowInfo().continueAsNewSuggested) {
      return await continueAsNew<typeof mediaCleanupWorkflowV2>();
    }
  }
}
