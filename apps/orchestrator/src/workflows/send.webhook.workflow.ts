import { proxyActivities } from '@temporalio/workflow';
import type { WebhookActivity } from '@gitroom/orchestrator/activities/webhook.activity';
import type { WebhookDelivery } from '@gitroom/nestjs-libraries/dtos/webhooks/webhooks.dto';

// about half an hour of attempts, a receiver that restarts misses nothing
const { deliverWebhook } = proxyActivities<WebhookActivity>({
  startToCloseTimeout: '1 minute',
  retry: {
    maximumAttempts: 6,
    backoffCoefficient: 2,
    initialInterval: '1 minute',
    maximumInterval: '30 minutes',
  },
});

const { webhookNotDelivered } = proxyActivities<WebhookActivity>({
  startToCloseTimeout: '1 minute',
  retry: {
    maximumAttempts: 3,
    backoffCoefficient: 1,
    initialInterval: '2 minutes',
  },
});

// One workflow per webhook and event
export async function sendWebhookWorkflow(delivery: WebhookDelivery) {
  try {
    await deliverWebhook(delivery);
  } catch (err) {
    await webhookNotDelivered(delivery);
  }
}
