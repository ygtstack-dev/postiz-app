import {
  continueAsNew,
  proxyActivities,
  sleep,
  workflowInfo,
} from '@temporalio/workflow';
import type { PostMetricsActivity } from '@gitroom/orchestrator/activities/post.metrics.activity';

const { capturePostMetrics } = proxyActivities<PostMetricsActivity>({
  startToCloseTimeout: '30 minute',
  retry: {
    maximumAttempts: 3,
    backoffCoefficient: 1,
    initialInterval: '2 minutes',
  },
});

// Looks every hour for the posts that reached an age their metrics are kept at
export async function postMetricsWorkflow() {
  let loops = 0;
  while (true) {
    // one page of posts an activity, a failed hour is tried the next
    try {
      let cursor: string | null = null;
      do {
        cursor = await capturePostMetrics({ cursor: cursor || undefined });
      } while (cursor);
    } catch (err) {
      /** the next hour **/
    }

    await sleep('1 hour');

    // keep the history small
    if (++loops >= 24 * 7 || workflowInfo().continueAsNewSuggested) {
      return await continueAsNew<typeof postMetricsWorkflow>();
    }
  }
}
