import {
  continueAsNew,
  proxyActivities,
  sleep,
  workflowInfo,
} from '@temporalio/workflow';
import type { ChatNotificationsActivity } from '@gitroom/orchestrator/activities/chat.notifications.activity';

const { sendChatNotifications } = proxyActivities<ChatNotificationsActivity>({
  startToCloseTimeout: '15 minute',
  retry: {
    maximumAttempts: 1,
  },
});

// Looks every five minutes for what the chats of the organizations are told:
// failed posts, an episode that takes off and the report of the day
export async function chatNotificationsWorkflow() {
  let loops = 0;
  while (true) {
    try {
      await sendChatNotifications();
    } catch (err) {
      /** the next run looks again **/
    }

    await sleep('5 minutes');

    // keep the history small
    if (++loops >= 12 * 24 || workflowInfo().continueAsNewSuggested) {
      return await continueAsNew<typeof chatNotificationsWorkflow>();
    }
  }
}
