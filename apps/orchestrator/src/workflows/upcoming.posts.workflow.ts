import {
  continueAsNew,
  proxyActivities,
  sleep,
  workflowInfo,
} from '@temporalio/workflow';
import type { PostActivity } from '@gitroom/orchestrator/activities/post.activity';

const { checkUpcomingPosts } = proxyActivities<PostActivity>({
  startToCloseTimeout: '30 minute',
  retry: {
    maximumAttempts: 3,
    backoffCoefficient: 1,
    initialInterval: '2 minutes',
  },
});

// Looks every hour at the posts due soon, so a channel to reconnect or a file
// that is gone is known before the post fails
export async function upcomingPostsWorkflow() {
  let loops = 0;
  while (true) {
    // one page of posts an activity, a failed hour is tried the next
    try {
      let cursor: string | null = null;
      do {
        cursor = await checkUpcomingPosts({ cursor: cursor || undefined });
      } while (cursor);
    } catch (err) {
      /** the next hour **/
    }

    await sleep('1 hour');

    // keep the history small
    if (++loops >= 24 * 7 || workflowInfo().continueAsNewSuggested) {
      return await continueAsNew<typeof upcomingPostsWorkflow>();
    }
  }
}
