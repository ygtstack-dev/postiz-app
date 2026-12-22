import { Injectable } from '@nestjs/common';
import { Activity, ActivityMethod } from 'nestjs-temporal-core';
import { WebhooksService } from '@gitroom/nestjs-libraries/database/prisma/webhooks/webhooks.service';
import { WebhookDelivery } from '@gitroom/nestjs-libraries/dtos/webhooks/webhooks.dto';

@Injectable()
@Activity()
export class WebhookActivity {
  constructor(private _webhooksService: WebhooksService) {}

  @ActivityMethod()
  async deliverWebhook(delivery: WebhookDelivery) {
    return this._webhooksService.deliver(delivery);
  }

  @ActivityMethod()
  async webhookNotDelivered(delivery: WebhookDelivery) {
    return this._webhooksService.notDelivered(delivery);
  }
}
