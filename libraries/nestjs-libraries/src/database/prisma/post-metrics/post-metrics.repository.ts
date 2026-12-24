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
        integration: {
          select: {
            providerIdentifier: true,
          },
        },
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
    completedAt: Date | null;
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
        completedAt: row.completedAt,
        createdAt: new Date(),
      },
      select: {
        id: true,
      },
    });
  }

  // The ages that wait for the numbers their platform is late with
  getIncomplete(take: number, cursor?: string) {
    return this._postMetrics.model.postMetrics.findMany({
      where: {
        completedAt: null,
        // the last row of the page before may be complete by now
        ...(cursor ? { id: { gt: cursor } } : {}),
      },
      orderBy: {
        id: 'asc',
      },
      take,
      select: {
        id: true,
        organizationId: true,
        postId: true,
        hours: true,
        metrics: true,
        createdAt: true,
      },
    });
  }

  getPublications(ids: string[]) {
    return this._post.model.post.findMany({
      where: {
        id: {
          in: ids,
        },
        deletedAt: null,
      },
      select: {
        id: true,
        publishDate: true,
        publishedAt: true,
        integration: {
          select: {
            providerIdentifier: true,
            disabled: true,
            refreshNeeded: true,
            inBetweenSteps: true,
          },
        },
      },
    });
  }

  complete(id: string, metrics: string, completedAt: Date | null) {
    return this._postMetrics.model.postMetrics.update({
      where: {
        id,
      },
      data: {
        metrics,
        completedAt,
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
        completedAt: true,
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
        completedAt: true,
      },
    });
  }

  // The same of every channel of the organization
  getLatestRows(orgId: string, hours: number, take: number) {
    return this._postMetrics.model.postMetrics.findMany({
      where: {
        organizationId: orgId,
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
        completedAt: true,
      },
    });
  }

  // The channels with a post that reached one of the ages since a moment
  getChannelsSince(orgId: string, hours: number[], since: Date) {
    return this._postMetrics.model.postMetrics.findMany({
      where: {
        organizationId: orgId,
        hours: {
          in: hours,
        },
        createdAt: {
          gte: since,
        },
      },
      distinct: ['integrationId', 'hours'],
      select: {
        integrationId: true,
        hours: true,
      },
    });
  }

  // The organizations with a post that reached an age in a period
  async getOrganizations(
    hours: number,
    since: Date,
    until: Date,
    take: number,
    cursor?: string
  ) {
    return (
      await this._postMetrics.model.postMetrics.findMany({
        where: {
          hours,
          createdAt: {
            gte: since,
            lt: until,
          },
          ...(cursor ? { organizationId: { gt: cursor } } : {}),
        },
        distinct: ['organizationId'],
        orderBy: {
          organizationId: 'asc',
        },
        take,
        select: {
          organizationId: true,
        },
      })
    ).map((row) => row.organizationId);
  }

  getEpisodePosts(orgId: string, ids: string[]) {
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
        batchId: true,
        content: true,
        publishDate: true,
        publishedAt: true,
        releaseURL: true,
        integration: {
          select: {
            id: true,
            name: true,
            picture: true,
            providerIdentifier: true,
          },
        },
      },
    });
  }

  getPostSettings(orgId: string, ids: string[]) {
    return this._post.model.post.findMany({
      where: {
        organizationId: orgId,
        id: {
          in: ids,
        },
      },
      select: {
        id: true,
        settings: true,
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
