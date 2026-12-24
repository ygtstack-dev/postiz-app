import {
  PrismaRepository,
  PrismaTransaction,
} from '@gitroom/nestjs-libraries/database/prisma/prisma.service';
import { Injectable } from '@nestjs/common';

@Injectable()
export class ChatNotificationsRepository {
  constructor(
    private _integration: PrismaRepository<'integration'>,
    private _post: PrismaRepository<'post'>,
    private _transaction: PrismaTransaction
  ) {}

  getChannels(orgId: string, providers: string[]) {
    return this._integration.model.integration.findMany({
      where: {
        organizationId: orgId,
        providerIdentifier: { in: providers },
        deletedAt: null,
      },
      orderBy: {
        createdAt: 'asc',
      },
      select: {
        id: true,
        name: true,
        customName: true,
        picture: true,
        providerIdentifier: true,
        disabled: true,
        refreshNeeded: true,
        inBetweenSteps: true,
        additionalSettings: true,
      },
    });
  }

  // The channels, a deleted one too, with a setting in their stored settings
  getMarkedChannels(orgId: string, marker: string) {
    return this._integration.model.integration.findMany({
      where: {
        organizationId: orgId,
        additionalSettings: { contains: marker },
      },
      select: {
        id: true,
        additionalSettings: true,
      },
    });
  }

  getActiveChannels(marker: string, providers: string[], orgIds?: string[]) {
    return this._integration.model.integration.findMany({
      where: {
        ...(orgIds ? { organizationId: { in: orgIds } } : {}),
        providerIdentifier: { in: providers },
        additionalSettings: { contains: marker },
        deletedAt: null,
        disabled: false,
        refreshNeeded: false,
        inBetweenSteps: false,
      },
      orderBy: {
        createdAt: 'asc',
      },
      select: {
        id: true,
        organizationId: true,
        providerIdentifier: true,
        additionalSettings: true,
      },
    });
  }

  saveAdditionalSettings(
    orgId: string,
    channels: { id: string; additionalSettings: string }[]
  ) {
    return this._transaction.model.$transaction(async (tx) => {
      for (const { id, additionalSettings } of channels) {
        await tx.integration.update({
          where: {
            organizationId: orgId,
            id,
          },
          data: {
            additionalSettings,
          },
          select: {
            id: true,
          },
        });
      }
    });
  }

  getPostTexts(orgId: string, ids: string[]) {
    return this._post.model.post.findMany({
      where: {
        organizationId: orgId,
        id: { in: ids },
      },
      select: {
        id: true,
        batchId: true,
        content: true,
        settings: true,
        integration: {
          select: {
            name: true,
            customName: true,
            providerIdentifier: true,
          },
        },
      },
    });
  }

  // The settings of the posts of an episode, on all of its channels
  getBatchSettings(orgId: string, batchIds: string[]) {
    return this._post.model.post.findMany({
      where: {
        organizationId: orgId,
        batchId: { in: batchIds },
        parentPostId: null,
        deletedAt: null,
      },
      select: {
        batchId: true,
        settings: true,
      },
    });
  }
}
