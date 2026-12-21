import { PrismaRepository } from '@gitroom/nestjs-libraries/database/prisma/prisma.service';
import { Injectable } from '@nestjs/common';
import { SaveMediaInformationDto } from '@gitroom/nestjs-libraries/dtos/media/save.media.information.dto';

// what the media cleanup needs to know of a post that uses a file
const cleanupPostSelect = {
  state: true,
  publishDate: true,
  publishedAt: true,
  deletedAt: true,
  intervalInDays: true,
} as const;

@Injectable()
export class MediaRepository {
  constructor(
    private _media: PrismaRepository<'media'>,
    private _post: PrismaRepository<'post'>,
    private _sets: PrismaRepository<'sets'>,
    private _signatures: PrismaRepository<'signatures'>,
    private _mediaCleanup: PrismaRepository<'mediaCleanup'>
  ) {}

  saveFile(org: string, fileName: string, filePath: string, originalName?: string) {
    return this._media.model.media.create({
      data: {
        organization: {
          connect: {
            id: org,
          },
        },
        name: fileName,
        path: filePath,
        originalName: originalName || null,
      },
      select: {
        id: true,
        name: true,
        originalName: true,
        path: true,
        thumbnail: true,
        alt: true,
        status: true,
      },
    });
  }

  startProcessing(org: string, id: string) {
    return this._media.model.media.update({
      where: { id, organizationId: org },
      data: { status: 'processing', processingError: null },
      select: { id: true, status: true },
    });
  }

  finishProcessing(
    org: string,
    id: string,
    data: { name?: string; path?: string; fileSize?: number; error?: string }
  ) {
    return this._media.model.media.update({
      where: { id, organizationId: org },
      data: {
        ...(data.name ? { name: data.name } : {}),
        ...(data.path ? { path: data.path } : {}),
        ...(data.fileSize ? { fileSize: data.fileSize } : {}),
        status: data.error ? 'failed' : 'ready',
        processingError: data.error || null,
      },
      select: { id: true, status: true },
    });
  }

  getMediaStatus(org: string, id: string) {
    return this._media.model.media.findFirst({
      where: {
        id,
        organizationId: org,
        deletedAt: null,
      },
      select: {
        id: true,
        name: true,
        originalName: true,
        path: true,
        thumbnail: true,
        alt: true,
        status: true,
        processingError: true,
      },
    });
  }

  getMediaById(id: string) {
    return this._media.model.media.findUnique({
      where: {
        id,
      },
    });
  }

  deleteMedia(org: string, id: string) {
    return this._media.model.media.update({
      where: {
        id,
        organizationId: org,
      },
      data: {
        deletedAt: new Date(),
      },
    });
  }

  saveMediaInformation(org: string, data: SaveMediaInformationDto) {
    return this._media.model.media.update({
      where: {
        id: data.id,
        organizationId: org,
      },
      data: {
        alt: data.alt,
        thumbnail: data.thumbnail,
        thumbnailTimestamp: data.thumbnailTimestamp,
      },
      select: {
        id: true,
        name: true,
        originalName: true,
        alt: true,
        thumbnail: true,
        path: true,
        thumbnailTimestamp: true,
      },
    });
  }

  async getMedia(org: string, page: number, search?: string) {
    const pageNum = (page || 1) - 1;
    const trimmedSearch = search?.trim();
    const searchFilter = trimmedSearch
      ? {
          originalName: {
            contains: trimmedSearch,
            mode: 'insensitive' as const,
          },
        }
      : {};
    const query = {
      where: {
        organization: {
          id: org,
        },
        deletedAt: null,
        status: { not: 'processing' },
        ...searchFilter,
      },
    };
    const pages = Math.ceil((await this._media.model.media.count(query)) / 18);
    const results = await this._media.model.media.findMany({
      where: {
        organizationId: org,
        deletedAt: null,
        // still being normalized: it shows up once the workflow releases it
        status: { not: 'processing' },
        ...searchFilter,
      },
      orderBy: {
        createdAt: 'desc',
      },
      select: {
        id: true,
        name: true,
        originalName: true,
        path: true,
        thumbnail: true,
        alt: true,
        thumbnailTimestamp: true,
        createdAt: true,
      },
      skip: pageNum * 18,
      take: 18,
    });

    return {
      pages,
      results,
    };
  }

  getCleanup(org: string) {
    return this._mediaCleanup.model.mediaCleanup.findUnique({
      where: {
        organizationId: org,
      },
    });
  }

  saveCleanup(
    org: string,
    data: { enabled: boolean; days: number; unattached?: boolean }
  ) {
    return this._mediaCleanup.model.mediaCleanup.upsert({
      where: {
        organizationId: org,
      },
      create: {
        organizationId: org,
        ...data,
      },
      update: data,
    });
  }

  // the organizations not cleaned since `due`
  cleanupOrganizations(take: number, due: Date, cursor?: string) {
    return this._mediaCleanup.model.mediaCleanup.findMany({
      where: {
        enabled: true,
        organization: {
          deletedAt: null,
        },
        OR: [{ lastRunAt: null }, { lastRunAt: { lte: due } }],
        ...(cursor ? { organizationId: { gt: cursor } } : {}),
      },
      orderBy: {
        organizationId: 'asc',
      },
      select: {
        organizationId: true,
        days: true,
        unattached: true,
      },
      take,
    });
  }

  recordCleanup(org: string, deleted: number, bytes: number) {
    return this._mediaCleanup.model.mediaCleanup.update({
      where: {
        organizationId: org,
      },
      data: {
        lastRunAt: new Date(),
        lastDeleted: deleted,
        lastFreedBytes: BigInt(bytes),
        totalFreedBytes: { increment: BigInt(bytes) },
      },
      select: {
        organizationId: true,
      },
    });
  }

  // a user picture, an agency logo or an app icon is never a post's file
  cleanupCandidates(org: string) {
    return this._media.model.media.findMany({
      where: {
        organizationId: org,
        deletedAt: null,
        userPicture: { none: {} },
        agencies: { none: {} },
        oauthApps: { none: {} },
      },
      select: {
        id: true,
        path: true,
        fileSize: true,
        createdAt: true,
        detachedAt: true,
      },
    });
  }

  // a tool attaches a file under an id of its own, its path names it then
  markDetached(org: string, ids: string[], paths: string[]) {
    return this._media.model.media.updateMany({
      where: {
        organizationId: org,
        OR: [{ id: { in: ids } }, { path: { in: paths } }],
        deletedAt: null,
      },
      data: {
        detachedAt: new Date(),
      },
    });
  }

  // one page of every post of the organization, deleted ones too, with the
  // fields a file can be named in
  organizationPosts(org: string, take: number, cursor?: string) {
    return this._post.model.post.findMany({
      where: {
        organizationId: org,
        ...(cursor ? { id: { gt: cursor } } : {}),
      },
      orderBy: {
        id: 'asc',
      },
      select: {
        id: true,
        image: true,
        settings: true,
        content: true,
        ...cleanupPostSelect,
      },
      take,
    });
  }

  // the content of the sets and live signatures of the organization
  async organizationTemplates(org: string) {
    const [sets, signatures] = await Promise.all([
      this._sets.model.sets.findMany({
        where: {
          organizationId: org,
        },
        select: {
          content: true,
        },
      }),
      this._signatures.model.signatures.findMany({
        where: {
          organizationId: org,
          deletedAt: null,
        },
        select: {
          content: true,
        },
      }),
    ]);
    return [...sets, ...signatures].map((template) => template.content);
  }

  deletedMedia(org: string, ids: string[], paths: string[] = []) {
    return this._media.model.media.findMany({
      where: {
        organizationId: org,
        OR: [{ id: { in: ids } }, { path: { in: paths } }],
        deletedAt: { not: null },
      },
      select: {
        id: true,
        path: true,
      },
    });
  }

  // a media the library deleted in the meantime is left as it is
  async softDeleteCleanedMedia(org: string, id: string) {
    const { count } = await this._media.model.media.updateMany({
      where: {
        id,
        organizationId: org,
        deletedAt: null,
      },
      data: {
        deletedAt: new Date(),
      },
    });
    return count > 0;
  }

  // every post of the organization, deleted ones too, whose media, settings
  // or text has the media, whether a set or a signature still has it, and
  // the media as it is now
  async mediaUses(org: string, media: { id: string; path: string }) {
    const has = (field: string) =>
      [media.id, media.path].map((key) => ({ [field]: { contains: key } }));

    const [current, posts, sets, signatures] = await Promise.all([
      this._media.model.media.findFirst({
        where: {
          id: media.id,
          organizationId: org,
        },
        select: {
          createdAt: true,
          detachedAt: true,
          deletedAt: true,
        },
      }),
      this._post.model.post.findMany({
        where: {
          organizationId: org,
          OR: [...has('image'), ...has('settings'), ...has('content')],
        },
        select: cleanupPostSelect,
      }),
      this._sets.model.sets.count({
        where: {
          organizationId: org,
          OR: has('content'),
        },
      }),
      this._signatures.model.signatures.count({
        where: {
          organizationId: org,
          deletedAt: null,
          OR: has('content'),
        },
      }),
    ]);

    return { media: current, posts, templates: sets + signatures };
  }
}
