import { Injectable } from '@nestjs/common';
import { PrismaRepository } from '@gitroom/nestjs-libraries/database/prisma/prisma.service';

@Injectable()
export class PostMetricsRepository {
  constructor(
    private _postMetrics: PrismaRepository<'postMetrics'>,
    private _post: PrismaRepository<'post'>
  ) {}

  // The posts planned in one of the periods that went out, a page at a time. A
  // repeating post is left out: it has a publication for every repeat.
  getPublishedAround(
    periods: { gte: Date; lte: Date }[],
    take: number,
    cursor?: string
  ) {
    return this._post.model.post.findMany({
      where: {
        OR: periods.map((publishDate) => ({ publishDate })),
        state: 'PUBLISHED',
        deletedAt: null,
        parentPostId: null,
        intervalInDays: null,
        releaseId: {
          not: null,
        },
        NOT: {
          releaseId: 'missing',
        },
        integration: {
          deletedAt: null,
          disabled: false,
          refreshNeeded: false,
          inBetweenSteps: false,
        },
      },
      orderBy: {
        id: 'asc',
      },
      take,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: {
        id: true,
        organizationId: true,
        integrationId: true,
        publishDate: true,
        publishedAt: true,
      },
    });
  }

  getCaptured(postIds: string[]) {
    return this._postMetrics.model.postMetrics.findMany({
      where: {
        postId: {
          in: postIds,
        },
      },
      select: {
        postId: true,
        hours: true,
        createdAt: true,
      },
    });
  }

  // a post that was published again starts over
  save(row: {
    organizationId: string;
    integrationId: string;
    postId: string;
    hours: number;
    metrics: string;
  }) {
    return this._postMetrics.model.postMetrics.upsert({
      where: {
        postId_hours: {
          postId: row.postId,
          hours: row.hours,
        },
      },
      create: row,
      update: {
        integrationId: row.integrationId,
        metrics: row.metrics,
        createdAt: new Date(),
      },
      select: {
        id: true,
      },
    });
  }

  getPostRows(orgId: string, postId: string) {
    return this._postMetrics.model.postMetrics.findMany({
      where: {
        organizationId: orgId,
        postId,
      },
      orderBy: {
        hours: 'asc',
      },
      select: {
        hours: true,
        metrics: true,
        createdAt: true,
      },
    });
  }

  // Newest first: at the same age that is also the order of publication
  getChannelRows(
    orgId: string,
    integrationId: string,
    hours: number,
    take: number
  ) {
    return this._postMetrics.model.postMetrics.findMany({
      where: {
        organizationId: orgId,
        integrationId,
        hours,
      },
      orderBy: {
        createdAt: 'desc',
      },
      take,
      select: {
        postId: true,
        metrics: true,
        createdAt: true,
      },
    });
  }

  getPosts(orgId: string, ids: string[]) {
    return this._post.model.post.findMany({
      where: {
        organizationId: orgId,
        id: {
          in: ids,
        },
        deletedAt: null,
      },
      select: {
        id: true,
        content: true,
        publishDate: true,
        publishedAt: true,
        releaseURL: true,
      },
    });
  }
}
