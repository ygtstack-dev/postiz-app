import {
  ArrayNotEmpty,
  IsArray,
  IsDefined,
  IsIn,
  IsOptional,
  IsString,
  IsUrl,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { IsSafeWebhookUrl } from '@gitroom/nestjs-libraries/dtos/webhooks/webhook.url.validator';

export const webhookEvents = [
  'post.published',
  'post.failed',
  'post.at_risk',
] as const;

export type WebhookEvent = (typeof webhookEvents)[number];

// One event on its way to one webhook, tried again until it is taken
export interface WebhookDelivery {
  webhookId: string;
  organizationId: string;
  event: WebhookEvent;
  deliveryId: string;
  body: string;
}

export class WebhooksIntegrationDto {
  @IsString()
  @IsDefined()
  id: string;
}

export class WebhooksDto {
  id: string;

  @IsString()
  @IsDefined()
  name: string;

  @IsString()
  @IsUrl()
  @IsDefined()
  @IsSafeWebhookUrl({
    message:
      'Webhook URL must be a public HTTPS URL and cannot point to internal network addresses',
  })
  url: string;

  @Type(() => WebhooksIntegrationDto)
  @IsDefined()
  @IsArray()
  @ValidateNested({ each: true })
  integrations: WebhooksIntegrationDto[];

  // left out, the webhook is told about published posts
  @IsOptional()
  @IsArray()
  @ArrayNotEmpty()
  @IsIn(webhookEvents, { each: true })
  events?: WebhookEvent[];
}

export class OnlyURL {
  @IsString()
  @IsUrl()
  @IsDefined()
  @IsSafeWebhookUrl({
    message:
      'URL must be a public HTTPS URL and cannot point to internal network addresses',
  })
  url: string;

  // the saved webhook the test is for, signed with its secret then
  @IsOptional()
  @IsString()
  id?: string;
}

export class UpdateDto {
  @IsString()
  @IsDefined()
  id: string;

  @IsString()
  @IsDefined()
  name: string;

  @IsString()
  @IsUrl()
  @IsDefined()
  @IsSafeWebhookUrl({
    message:
      'Webhook URL must be a public HTTPS URL and cannot point to internal network addresses',
  })
  url: string;

  @Type(() => WebhooksIntegrationDto)
  @IsDefined()
  @IsArray()
  @ValidateNested({ each: true })
  integrations: WebhooksIntegrationDto[];

  // left out, the webhook keeps its events
  @IsOptional()
  @IsArray()
  @ArrayNotEmpty()
  @IsIn(webhookEvents, { each: true })
  events?: WebhookEvent[];
}
