import { HttpException, Injectable, NotFoundException } from '@nestjs/common';
import { createHmac } from 'crypto';
import { TemporalService } from 'nestjs-temporal-core';
import { WorkflowExecutionAlreadyStartedError } from '@temporalio/client';
import { AuthService } from '@gitroom/helpers/auth/auth.service';
import { makeId } from '@gitroom/nestjs-libraries/services/make.is';
import { makeSecureId } from '@gitroom/nestjs-libraries/services/make.secure.id';
import { NotificationService } from '@gitroom/nestjs-libraries/database/prisma/notifications/notification.service';
import { getSsrfSafeDispatcher } from '@gitroom/nestjs-libraries/dtos/webhooks/ssrf.safe.dispatcher';
import { WebhooksRepository } from '@gitroom/nestjs-libraries/database/prisma/webhooks/webhooks.repository';
import {
  OnlyURL,
  UpdateDto,
  WebhookDelivery,
  WebhookEvent,
  WebhooksDto,
} from '@gitroom/nestjs-libraries/dtos/webhooks/webhooks.dto';

const DELIVERY_TIMEOUT = 15_000;

@Injectable()
export class WebhooksService {
  constructor(
    private _webhooksRepository: WebhooksRepository,
    private _temporalService: TemporalService,
    private _notificationService: NotificationService
  ) {}

  getTotal(orgId: string) {
    return this._webhooksRepository.getTotal(orgId);
  }

  async getWebhooks(orgId: string) {
    return (await this._webhooksRepository.getWebhooks(orgId)).map(
      ({ secret, ...webhook }) => ({ ...webhook, hasSecret: !!secret })
    );
  }

  // Before anything is saved: without its channels a webhook is told about all
  private async checkChannels(
    orgId: string,
    { integrations }: Pick<WebhooksDto, 'integrations'>
  ) {
    const found = await this._webhooksRepository.countChannels(
      orgId,
      integrations.map((p) => p.id)
    );
    if (found !== integrations.length) {
      throw new HttpException(
        { code: 'channel_not_found', message: 'Channel not found' },
        404
      );
    }
  }

  async createWebhook(orgId: string, body: WebhooksDto) {
    await this.checkChannels(orgId, body);
    // with an id it would change that webhook, also a deleted one
    return this._webhooksRepository.createWebhook(orgId, { ...body, id: '' });
  }

  // the plan limit is checked when a webhook is created, so an update only
  // changes a webhook the organization already has
  async updateWebhook(orgId: string, body: UpdateDto) {
    const webhook = await this._webhooksRepository.getWebhook(orgId, body.id);
    if (!webhook) {
      throw new NotFoundException('Webhook not found');
    }

    await this.checkChannels(orgId, body);
    return this._webhooksRepository.createWebhook(orgId, body);
  }

  async deleteWebhook(orgId: string, id: string) {
    if (!(await this._webhooksRepository.getWebhook(orgId, id))) {
      throw new NotFoundException('Webhook not found');
    }

    return this._webhooksRepository.deleteWebhook(orgId, id);
  }

  // A new secret replaces the one before, it is only readable in this answer
  async createSecret(orgId: string, id: string) {
    if (!(await this._webhooksRepository.getWebhook(orgId, id))) {
      throw new NotFoundException('Webhook not found');
    }

    const secret = 'whsec_' + makeSecureId(48);
    await this._webhooksRepository.setSecret(
      orgId,
      id,
      AuthService.fixedEncryption(secret)
    );
    return { secret };
  }

  // Starts a delivery for every webhook of the channel that asked for the
  // event, one for each `run` however often it is called. Never fails its
  // caller.
  async notify(
    orgId: string,
    event: WebhookEvent,
    integrationId: string,
    run: string,
    loadPosts: () => Promise<object[]>
  ) {
    try {
      const webhooks = (
        await this._webhooksRepository.getWebhooks(orgId)
      ).filter(
        (webhook) =>
          webhook.events.includes(event) &&
          (webhook.integrations.length === 0 ||
            webhook.integrations.some(
              (i) => i.integration.id === integrationId
            ))
      );

      if (webhooks.length === 0) {
        return;
      }

      const body = JSON.stringify(await loadPosts());
      const deliveryId = `${event}_${run}`;
      await Promise.all(
        webhooks.map(async (webhook) => {
          try {
            await this._temporalService.client
              .getRawClient()
              ?.workflow.start('sendWebhookWorkflow', {
                workflowId: `webhook_${webhook.id}_${deliveryId}`,
                taskQueue: 'main',
                workflowIdReusePolicy: 'REJECT_DUPLICATE',
                args: [
                  {
                    webhookId: webhook.id,
                    organizationId: orgId,
                    event,
                    deliveryId,
                    body,
                  },
                ],
              });
          } catch (err) {
            if (!(err instanceof WorkflowExecutionAlreadyStartedError)) {
              console.error(
                `Could not start the delivery of webhook ${webhook.id}:`,
                (err as Error)?.message
              );
            }
          }
        })
      );
    } catch (err) {
      console.error(
        `Could not start the ${event} webhooks of organization ${orgId}:`,
        (err as Error)?.message
      );
    }
  }

  // Throws when the webhook did not take the event, so it is tried again
  async deliver(delivery: WebhookDelivery) {
    const webhook = await this._webhooksRepository.getWebhook(
      delivery.organizationId,
      delivery.webhookId
    );
    if (!webhook?.events.includes(delivery.event)) {
      return;
    }

    try {
      await this.send(webhook, delivery);
    } catch (err) {
      // Receivers from before the retries may act on every request they get: a
      // published post is sent to them once, a secret asks for the retries.
      if (delivery.event === 'post.published' && !webhook.secret) {
        console.error(
          `Webhook ${webhook.id} did not take ${delivery.deliveryId}:`,
          (err as Error)?.message
        );
        return;
      }
      throw err;
    }
  }

  // An event with example posts. Signed only for the saved address: the secret
  // is shared with nobody else.
  async sendTest(orgId: string, { url, id }: OnlyURL, body: object) {
    const webhook = id
      ? await this._webhooksRepository.getWebhook(orgId, id)
      : null;
    await this.send(
      { url, secret: webhook?.url === url ? webhook.secret : null },
      {
        event: 'post.published',
        deliveryId: `test_${makeId(10)}`,
        body: JSON.stringify(body),
      }
    );
  }

  private async send(
    webhook: { url: string; secret: string | null },
    {
      event,
      deliveryId,
      body,
    }: Pick<WebhookDelivery, 'event' | 'deliveryId' | 'body'>
  ) {
    const time = Math.floor(Date.now() / 1000);
    const { status, ok } = await fetch(webhook.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Postiz-Event': event,
        'X-Postiz-Delivery': deliveryId,
        ...(webhook.secret
          ? {
              'X-Postiz-Signature': `t=${time},v1=${createHmac(
                'sha256',
                AuthService.fixedDecryption(webhook.secret)
              )
                .update(`${time}.${event}.${deliveryId}.${body}`)
                .digest('hex')}`,
            }
          : {}),
      },
      body,
      // fetch follows most redirects with a GET without the body: where a
      // failed delivery is tried again and reported, a redirect is one
      redirect:
        event === 'post.published' && !webhook.secret ? 'follow' : 'manual',
      signal: AbortSignal.timeout(DELIVERY_TIMEOUT),
      // webhook.url is validated at save time, but DNS can change between then
      // and now - pin resolution like every other user-influenced request.
      // @ts-ignore — undici option, not in lib.dom fetch types
      dispatcher: getSsrfSafeDispatcher(),
    });

    if (!ok) {
      throw new Error(`The webhook answered with status ${status}`);
    }
  }

  async notDelivered({ webhookId, organizationId, event }: WebhookDelivery) {
    const webhook = await this._webhooksRepository.getWebhook(
      organizationId,
      webhookId
    );
    if (!webhook) {
      return;
    }

    await this._notificationService.inAppNotification(
      organizationId,
      'A webhook could not be delivered',
      `Your webhook "${webhook.name}" did not accept the ${event} event after several attempts. Please check its address.`
    );
  }
}
