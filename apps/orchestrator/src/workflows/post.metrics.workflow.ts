import {
  continueAsNew,
  proxyActivities,
  sleep,
  workflowInfo,
} from '@temporalio/workflow';
import type { PostMetricsActivity } from '@gitroom/orchestrator/activities/post.metrics.activity';

const { capturePostMetrics, completePostMetrics, sendWeeklySummaries } =
  proxyActivities<PostMetricsActivity>({
    startToCloseTimeout: '30 minute',
    retry: {
      maximumAttempts: 3,
      backoffCoefficient: 1,
      initialInterval: '2 minutes',
    },
  });

// Looks every hour for the posts that reached an age their metrics are kept
// at, adds what a platform was late with and tells how the week went
export async function postMetricsWorkflow() {
  let loops = 0;
  while (true) {
    for (const work of [
      capturePostMetrics,
      completePostMetrics,
      sendWeeklySummaries,
    ]) {
      // one page an activity, a failed hour is tried the next
      try {
        let cursor: string | null = null;
        do {
          cursor = await work({ cursor: cursor || undefined });
        } while (cursor);
      } catch (err) {
        /** the next hour **/
      }
    }

    await sleep('1 hour');

    // keep the history small
    if (++loops >= 24 * 7 || workflowInfo().continueAsNewSuggested) {
      return await continueAsNew<typeof postMetricsWorkflow>();
    }
  }
}
