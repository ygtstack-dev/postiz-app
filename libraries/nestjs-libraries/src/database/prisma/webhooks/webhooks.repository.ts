import { PrismaRepository } from '@gitroom/nestjs-libraries/database/prisma/prisma.service';
import { Injectable } from '@nestjs/common';
import { WebhooksDto } from '@gitroom/nestjs-libraries/dtos/webhooks/webhooks.dto';
import { v4 as uuidv4 } from 'uuid';

@Injectable()
export class WebhooksRepository {
  constructor(
    private _webhooks: PrismaRepository<'webhooks'>,
    private _integration: PrismaRepository<'integration'>
  ) {}

  // also the deleted ones, a saved webhook can still name them
  countChannels(orgId: string, ids: string[]) {
    return this._integration.model.integration.count({
      where: {
        organizationId: orgId,
        id: {
          in: ids,
        },
      },
    });
  }

  getTotal(orgId: string) {
    return this._webhooks.model.webhooks.count({
      where: {
        organizationId: orgId,
        deletedAt: null,
      },
    });
  }

  getWebhooks(orgId: string) {
    return this._webhooks.model.webhooks.findMany({
      where: {
        organizationId: orgId,
        deletedAt: null,
      },
      select: {
        id: true,
        name: true,
        url: true,
        events: true,
        secret: true,
        organizationId: true,
        createdAt: true,
        updatedAt: true,
        deletedAt: true,
        integrations: {
          select: {
            integration: {
              select: {
                id: true,
                picture: true,
                name: true,
              },
            },
          },
        },
      },
    });
  }

  getWebhook(orgId: string, id: string) {
    return this._webhooks.model.webhooks.findFirst({
      where: {
        id,
        organizationId: orgId,
        deletedAt: null,
      },
      select: {
        id: true,
        name: true,
        url: true,
        events: true,
        secret: true,
      },
    });
  }

  setSecret(orgId: string, id: string, secret: string) {
    return this._webhooks.model.webhooks.update({
      where: {
        id,
        organizationId: orgId,
      },
      data: {
        secret,
      },
      select: {
        id: true,
      },
    });
  }

  deleteWebhook(orgId: string, id: string) {
    return this._webhooks.model.webhooks.update({
      where: {
        id,
        organizationId: orgId,
      },
      data: {
        deletedAt: new Date(),
      },
      select: {
        id: true,
      },
    });
  }

  deleteWebhooksForAccount(orgId: string) {
    return this._webhooks.model.webhooks.updateMany({
      where: {
        organizationId: orgId,
      },
      data: {
        secret: null,
        deletedAt: new Date(),
      },
    });
  }

  async createWebhook(orgId: string, body: WebhooksDto) {
    const { id } = await this._webhooks.model.webhooks.upsert({
      where: {
        id: body.id || uuidv4(),
        organizationId: orgId,
      },
      create: {
        organizationId: orgId,
        url: body.url,
        name: body.name,
        ...(body.events ? { events: body.events } : {}),
      },
      update: {
        url: body.url,
        name: body.name,
        ...(body.events ? { events: body.events } : {}),
      },
      select: {
        id: true,
      },
    });

    await this._webhooks.model.webhooks.update({
      where: {
        id,
        organizationId: orgId,
      },
      data: {
        integrations: {
          deleteMany: {},
          create: body.integrations.map((integration) => ({
            integrationId: integration.id,
          })),
        },
      },
      select: {
        id: true,
      },
    });

    return { id };
  }
}
