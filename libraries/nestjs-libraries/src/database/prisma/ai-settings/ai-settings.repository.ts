import { PrismaRepository } from '@gitroom/nestjs-libraries/database/prisma/prisma.service';
import { Injectable } from '@nestjs/common';

@Injectable()
export class AiSettingsRepository {
  constructor(
    private _aiSettings: PrismaRepository<'aiSettings'>,
    private _aiUsage: PrismaRepository<'aiUsage'>
  ) {}

  getSettings(orgId: string) {
    return this._aiSettings.model.aiSettings.findUnique({
      where: {
        organizationId: orgId,
      },
      select: {
        apiKey: true,
        model: true,
        monthlyLimit: true,
      },
    });
  }

  saveSettings(
    orgId: string,
    data: { apiKey: string; model: string; monthlyLimit: number }
  ) {
    return this._aiSettings.model.aiSettings.upsert({
      where: {
        organizationId: orgId,
      },
      create: {
        organizationId: orgId,
        ...data,
      },
      update: data,
      select: {
        organizationId: true,
      },
    });
  }

  removeKey(orgId: string) {
    return this._aiSettings.model.aiSettings.updateMany({
      where: {
        organizationId: orgId,
      },
      data: {
        apiKey: null,
      },
    });
  }

  async getSpent(orgId: string, month: string) {
    const usage = await this._aiUsage.model.aiUsage.findUnique({
      where: {
        organizationId_month: {
          organizationId: orgId,
          month,
        },
      },
      select: {
        spent: true,
      },
    });

    return usage?.spent || 0;
  }

  // The database compares and adds in one statement: calls at the same moment
  // cannot take the same room
  async book(orgId: string, month: string, amount: number, limit: number) {
    await this._aiUsage.model.aiUsage.createMany({
      data: [{ organizationId: orgId, month }],
      skipDuplicates: true,
    });

    const { count } = await this._aiUsage.model.aiUsage.updateMany({
      where: {
        organizationId: orgId,
        month,
        spent: {
          lte: limit - amount,
        },
      },
      data: {
        spent: {
          increment: amount,
        },
      },
    });

    return count > 0;
  }

  settle(orgId: string, month: string, change: number) {
    return this._aiUsage.model.aiUsage.updateMany({
      where: {
        organizationId: orgId,
        month,
      },
      data: {
        spent: {
          increment: change,
        },
      },
    });
  }
}
