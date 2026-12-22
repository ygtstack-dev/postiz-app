import { BadRequestException, HttpException, Injectable } from '@nestjs/common';
import { MediaRepository } from '@gitroom/nestjs-libraries/database/prisma/media/media.repository';
import { OpenaiService } from '@gitroom/nestjs-libraries/openai/openai.service';
import { generationError } from '@gitroom/nestjs-libraries/openai/generation.error';
import { SubscriptionService } from '@gitroom/nestjs-libraries/database/prisma/subscriptions/subscription.service';
import { Organization, State } from '@prisma/client';
import { SaveMediaInformationDto } from '@gitroom/nestjs-libraries/dtos/media/save.media.information.dto';
import { MediaCleanupDto } from '@gitroom/nestjs-libraries/dtos/media/media.cleanup.dto';
import { ChunkedUploadDto } from '@gitroom/nestjs-libraries/dtos/media/chunked.upload.dto';
import { VideoManager } from '@gitroom/nestjs-libraries/videos/video.manager';
import { VideoDto } from '@gitroom/nestjs-libraries/dtos/videos/video.dto';
import { UploadFactory } from '@gitroom/nestjs-libraries/upload/upload.factory';
import {
  AuthorizationActions,
  Sections,
  SubscriptionException,
} from '@gitroom/backend/services/auth/permissions/permission.exception.class';
import { TemporalService } from 'nestjs-temporal-core';
import { TypedSearchAttributes } from '@temporalio/common';
import { organizationId } from '@gitroom/nestjs-libraries/temporal/temporal.search.attribute';
import { makeId } from '@gitroom/nestjs-libraries/services/make.is';
import { timer } from '@gitroom/helpers/utils/timer';
import { MediaProcessorJob } from '@gitroom/nestjs-libraries/upload/media.processor.interface';
import { extname } from 'path';
import { Readable } from 'stream';
import { randomBytes } from 'crypto';
import { chunk } from 'lodash';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import { getSsrfSafeDispatcher } from '@gitroom/nestjs-libraries/dtos/webhooks/ssrf.safe.dispatcher';
import {
  getMaxSize,
  uploadStreamToStorage,
} from '@gitroom/nestjs-libraries/upload/custom.upload.validation';

const CLEANUP_PAGE = 20;
const CLEANUP_POSTS_PAGE = 500;
const CLEANUP_FILES_AT_ONCE = 50;
// an organization is cleaned once a day: the workflow looks every hour, the
// ten minutes let the look a day later find it due even when it came early
const CLEANUP_EVERY = (24 * 60 - 10) * 60 * 1000;
// a save of the posts and a deletion of the cleanup take turns per
// organization; both are short, the lock outlives a holder that died
const MEDIA_LOCK_SECONDS = 30;
const MEDIA_LOCK_WAIT = (MEDIA_LOCK_SECONDS + 5) * 1000;
const MEDIA_LOCK_POLL = 50;
const MEDIA_LOCK_ANSWER = 5000;
// a holder whose time ended must not delete the lock of the next one
const MEDIA_UNLOCK =
  "return redis.call('get', KEYS[1]) == ARGV[1] and redis.call('del', KEYS[1])";
// the cleanup pauses after each file so a save waiting for the lock gets it
const CLEANUP_PAUSE = 100;

// published: the posts using the file were published, deleted: they were all
// deleted, detached: an edit took it out of its post, removed: it was deleted
// from the media library, unattached: no post ever used it
const CLEANUP_KINDS = [
  'published',
  'deleted',
  'detached',
  'removed',
  'unattached',
] as const;
type CleanupKind = (typeof CLEANUP_KINDS)[number];

type CleanupMedia = {
  id: string;
  path: string;
  createdAt: Date;
  detachedAt: Date | null;
  deletedAt: Date | null;
};

type MediaUse = {
  group: string;
  parentPostId: string | null;
  delay: number;
  state: State;
  publishDate: Date;
  publishedAt: Date | null;
  deletedAt: Date | null;
  intervalInDays: number | null;
};

// the live posts by their group: the first one and the minutes the comments
// wait in all
type Threads = Map<string, { first?: MediaUse; delay: number }>;

// What every upload is normalized to before a provider ever sees it. The
// service applies exactly these, so a platform-specific need belongs in the
// provider, not here.
const VIDEO_RULES: MediaProcessorJob['rules'] = {
  short_side_min: 1080,
  short_side_max: 1080,
  long_side_max: 1920,
  video: {
    container: 'mp4',
    video_codec: 'h264',
    profile: 'high',
    pixel_format: 'yuv420p',
    fps_max: 60,
    quality: 23,
    audio_codec: 'aac',
    audio_bitrate_kbps: 128,
    audio_sample_rate: 48000,
    faststart: true,
  },
};
const IMAGE_RULES: MediaProcessorJob['rules'] = {
  short_side_min: 1,
  short_side_max: 1080,
  long_side_max: 1920,
  image: { jpeg_quality: 90, keep_format: true },
};
const LIMITS: MediaProcessorJob['limits'] = {
  max_input_bytes: 1073741824,
  max_duration_seconds: 900,
  timeout_seconds: 1200,
};
// Extension of the normalized file and the content type the presigned PUT is
// minted for; anything else (gif, avif, ...) is stored as uploaded
const PROCESSABLE: Record<
  string,
  { type: 'video' | 'image'; ext: string; contentType: string }
> = {
  '.mp4': { type: 'video', ext: 'mp4', contentType: 'video/mp4' },
  '.mov': { type: 'video', ext: 'mp4', contentType: 'video/mp4' },
  '.jpg': { type: 'image', ext: 'jpg', contentType: 'image/jpeg' },
  '.jpeg': { type: 'image', ext: 'jpg', contentType: 'image/jpeg' },
  '.png': { type: 'image', ext: 'png', contentType: 'image/png' },
  '.webp': { type: 'image', ext: 'webp', contentType: 'image/webp' },
};
// Formats a post can carry without normalization; anything else only exists to be converted
const USABLE_AS_IS = new Set([
  '.mp4',
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.gif',
]);

@Injectable()
export class MediaService {
  private storage = UploadFactory.createStorage();
  private processor = UploadFactory.createProcessor();
  private chunkedUpload = UploadFactory.createChunkedUpload();

  constructor(
    private _mediaRepository: MediaRepository,
    private _openAi: OpenaiService,
    private _subscriptionService: SubscriptionService,
    private _videoManager: VideoManager,
    private _temporalService: TemporalService
  ) {}

  async deleteMedia(org: string, id: string) {
    return this._mediaRepository.deleteMedia(org, id);
  }

  getMediaByPath(org: string, path: string) {
    return this._mediaRepository.getMediaByPath(org, path);
  }

  // Media deleted from the library whose file is gone too, as the media
  // cleanup leaves them; a deleted media keeps its file otherwise, also while
  // the storage can't tell
  async unavailableMedia(org: string, ids: string[], paths: string[] = []) {
    if (!ids.length && !paths.length) {
      return [];
    }
    const unavailable: string[] = [];
    for (const media of await this._mediaRepository.deletedMedia(
      org,
      ids,
      paths
    )) {
      const size = await this.storage.fileSize(media.path).catch(() => 0);
      if (size === undefined) {
        unavailable.push(media.id);
      }
    }
    return unavailable;
  }

  async getCleanup(org: string) {
    const cleanup = await this._mediaRepository.getCleanup(org);
    return {
      enabled: cleanup?.enabled ?? false,
      days: cleanup?.days ?? 3,
      unattached: cleanup?.unattached ?? false,
      lastRunAt: cleanup?.lastRunAt ?? null,
      lastDeleted: cleanup?.lastDeleted ?? 0,
      lastFreedBytes: Number(cleanup?.lastFreedBytes ?? 0),
      totalFreedBytes: Number(cleanup?.totalFreedBytes ?? 0),
    };
  }

  async saveCleanup(org: string, body: MediaCleanupDto) {
    await this._mediaRepository.saveCleanup(org, {
      enabled: body.enabled,
      days: body.days,
      ...(body.unattached === undefined ? {} : { unattached: body.unattached }),
    });
    return this.getCleanup(org);
  }

  // What the next cleanup would delete, by kind; the uploads no post ever
  // used are counted in the total only when the organization cleans them
  async previewCleanup(org: string, days?: number) {
    const cleanup = await this.getCleanup(org);
    const media = await this.cleanableMedia(org, days || cleanup.days);
    const total = (items: typeof media) => ({
      count: items.length,
      bytes: items.reduce((all, item) => all + item.bytes, 0),
    });
    return {
      ...total(
        media.filter((item) => item.kind !== 'unattached' || cleanup.unattached)
      ),
      groups: Object.fromEntries(
        CLEANUP_KINDS.map((kind) => [
          kind,
          total(media.filter((item) => item.kind === kind)),
        ])
      ) as Record<CleanupKind, { count: number; bytes: number }>,
    };
  }

  markDetached(org: string, ids: string[], paths: string[]) {
    return this._mediaRepository.markDetached(org, ids, paths);
  }

  // Runs a save of the organization's posts while the media cleanup can't
  // delete one of its files: the cleanup would not see the post it adds. A
  // save never fails for the lock, it runs anyway when it can't get it, and
  // takes none in an organization without the cleanup.
  async holdMediaCleanup<T>(org: string, run: () => Promise<T>) {
    if (!(await this.getCleanup(org)).enabled) {
      return run();
    }
    const lock = await this.lockMediaCleanup(org);
    try {
      return await run();
    } finally {
      await this.unlockMediaCleanup(org, lock?.token);
    }
  }

  private async lockMediaCleanup(org: string) {
    const token = makeId(20);
    const until = Date.now() + MEDIA_LOCK_WAIT;
    let taken = Date.now();
    try {
      while (
        !(await this.answered(
          ioRedis.set(
            `media_cleanup_lock:${org}`,
            token,
            'EX',
            MEDIA_LOCK_SECONDS,
            'NX'
          )
        ))
      ) {
        if (Date.now() > until) {
          console.error(`The media cleanup lock of ${org} stayed taken`);
          return null;
        }
        await timer(MEDIA_LOCK_POLL);
        taken = Date.now();
      }
      return { token, taken };
    } catch (err) {
      console.error(
        `Could not take the media cleanup lock of ${org}:`,
        (err as Error)?.message
      );
      return null;
    }
  }

  private async unlockMediaCleanup(org: string, token?: string) {
    if (!token) {
      return;
    }
    try {
      await this.answered(
        ioRedis.eval(MEDIA_UNLOCK, 1, `media_cleanup_lock:${org}`, token)
      );
    } catch (err) {
      /** it ends with its time **/
    }
  }

  // without a connection a command waits for the next one, however long
  private async answered<T>(command: Promise<T>) {
    let timeout: NodeJS.Timeout;
    try {
      return await Promise.race([
        command,
        new Promise<never>((_, reject) => {
          timeout = setTimeout(
            () => reject(new Error('Redis did not answer')),
            MEDIA_LOCK_ANSWER
          );
        }),
      ]);
    } finally {
      clearTimeout(timeout!);
    }
  }

  // One page of the organizations that turned the cleanup on and were not
  // cleaned for a day; returns the cursor of the next page, or null after the
  // last one
  async cleanupPublishedMedia(cursor?: string) {
    if (!cursor) {
      await this.removeStaleUploads();
    }
    const page = await this._mediaRepository.cleanupOrganizations(
      CLEANUP_PAGE,
      new Date(Date.now() - CLEANUP_EVERY),
      cursor
    );
    for (const { organizationId, days, unattached } of page) {
      try {
        await this.cleanupOrganizationMedia(organizationId, days, unattached);
      } catch (err) {
        console.error(
          `Media cleanup failed for organization ${organizationId}:`,
          (err as Error)?.message
        );
      }
    }
    return page.length === CLEANUP_PAGE
      ? page[page.length - 1].organizationId
      : null;
  }

  // each file under the lock a save of the posts takes too, a file it can't
  // lock waits for the next run. The choice of the organization is read again
  // for each file, a long run stops once the cleanup is turned off.
  private async cleanupOrganizationMedia(
    org: string,
    days: number,
    unattached: boolean
  ) {
    let deleted = 0;
    let bytes = 0;
    let finished = false;
    try {
      for (const media of await this.cleanableMedia(org, days)) {
        if (media.kind === 'unattached' && !unattached) {
          continue;
        }
        const lock = await this.lockMediaCleanup(org);
        if (!lock) {
          continue;
        }
        try {
          const cleanup = await this.getCleanup(org);
          if (!cleanup.enabled) {
            break;
          }
          const freed = await this.cleanupFile(
            org,
            media,
            cleanup.days,
            cleanup.unattached,
            lock.taken
          );
          if (freed !== null) {
            deleted++;
            bytes += freed;
          }
        } finally {
          await this.unlockMediaCleanup(org, lock.token);
        }
        await timer(CLEANUP_PAUSE);
      }
      finished = true;
    } finally {
      await this._mediaRepository.recordCleanup(org, deleted, bytes, finished);
    }
  }

  // the uses and the media are read again, a post may have taken the file
  // or an edit taken it out since. The row goes first: a file left behind
  // only wastes space, a row without its file would be a broken item in the
  // media library. Returns the bytes freed, or null when the file stays.
  private async cleanupFile(
    org: string,
    media: CleanupMedia & { bytes: number },
    days: number,
    unattached: boolean,
    locked: number
  ) {
    const {
      media: current,
      posts,
      elsewhere,
      threads: threadPosts,
      kept,
    } = await this._mediaRepository.mediaUses(org, media);
    const threads: Threads = new Map();
    threadPosts.forEach((post) => this.addToThread(threads, post));
    if (
      !current ||
      kept ||
      elsewhere.some((post) => this.waits(this.asPublished(post, threads)))
    ) {
      return null;
    }
    const kind = this.cleanupKind(
      { ...media, ...current },
      posts.map((post) => this.asPublished(post, threads)),
      days
    );
    // a save goes on once the lock ends, its post is not in this answer
    if (Date.now() - locked > (MEDIA_LOCK_SECONDS * 1000) / 2) {
      console.error(`Media ${media.id} took too long to check, it stays`);
      return null;
    }
    if (
      !kind ||
      (kind === 'unattached' && !unattached) ||
      (!current.deletedAt &&
        !(await this._mediaRepository.softDeleteCleanedMedia(org, media.id)))
    ) {
      return null;
    }
    try {
      await this.storage.removeFile(media.path);
      return media.bytes;
    } catch (err) {
      console.error(
        `Could not remove the file of cleaned media ${media.id}:`,
        (err as Error)?.message
      );
      return 0;
    }
  }

  // The files of the organization its posts no longer need, with why, the
  // posts read once a page for all of them. A media that is already deleted
  // counts while its file is there.
  private async cleanableMedia(org: string, days: number) {
    const library = await this._mediaRepository.cleanupCandidates(org);
    const candidates = library.filter((media) =>
      this.storage.isStoredUrl(media.path)
    );
    if (!candidates.length) {
      return [];
    }

    const namedIn = this.mediaFinder(candidates);
    const uses = new Map(
      candidates.map((media) => [media.id, [] as MediaUse[]])
    );
    const threads: Threads = new Map();

    let cursor: string | undefined;
    do {
      const posts = await this._mediaRepository.organizationPosts(
        org,
        CLEANUP_POSTS_PAGE,
        cursor
      );
      for (const { image, settings, content, ...post } of posts) {
        this.addToThread(threads, post);
        for (const id of namedIn([image, settings, content])) {
          uses.get(id)!.push(post);
        }
      }
      cursor =
        posts.length === CLEANUP_POSTS_PAGE
          ? posts[posts.length - 1].id
          : undefined;
    } while (cursor);

    const kept = namedIn(await this._mediaRepository.organizationKeepers(org));
    // a cover stays as long as a video of the library has it
    const covers = new Set(
      library
        .filter((media) => !media.deletedAt && media.thumbnail !== media.path)
        .map((media) => media.thumbnail)
    );
    const cleanable = candidates.flatMap((media) => {
      const kind =
        covers.has(media.path) || kept.has(media.id)
          ? null
          : this.cleanupKind(
              media,
              uses
                .get(media.id)!
                .map((post) => this.asPublished(post, threads)),
              days
            );
      return kind ? [{ media, kind }] : [];
    });

    const files: (CleanupMedia & { bytes: number; kind: CleanupKind })[] = [];
    for (const page of chunk(cleanable, CLEANUP_FILES_AT_ONCE)) {
      const sizes = await Promise.all(
        page.map(({ media }) =>
          this.storage.fileSize(media.path).catch((): undefined => undefined)
        )
      );
      page.forEach(({ media, kind }, index) => {
        if (media.deletedAt && !sizes[index]) {
          return;
        }
        files.push({
          id: media.id,
          path: media.path,
          createdAt: media.createdAt,
          detachedAt: media.detachedAt,
          deletedAt: media.deletedAt,
          bytes: sizes[index] ?? media.fileSize,
          kind,
        });
      });
    }

    return files;
  }

  // Answers the ids of the media some texts name, by their id or their path.
  // The words of a text are looked up, searching each text for each file
  // blocked the process for seconds in a large library.
  private mediaFinder(library: { id: string; path: string }[]) {
    const words = (text: string) => text.match(/[\w-]+/g) || [];
    const byWord = new Map<string, { id: string; path: string }[]>();
    for (const media of library) {
      const [file] = words(media.path.split('/').pop()!);
      for (const word of new Set([media.id, file])) {
        byWord.set(word, [...(byWord.get(word) || []), media]);
      }
    }

    return (texts: (string | null | undefined)[]) => {
      const named = new Set<string>();
      for (const text of texts) {
        for (const word of new Set(words(text || ''))) {
          for (const { id, path } of byWord.get(word) || []) {
            if (word === id || text!.includes(path)) {
              named.add(id);
            }
          }
        }
      }
      return named;
    };
  }

  private addToThread(threads: Threads, post: MediaUse) {
    if (post.deletedAt) {
      return;
    }
    const thread = threads.get(post.group) || { delay: 0 };
    threads.set(post.group, {
      first: post.parentPostId ? thread.first : post,
      delay: thread.delay + Math.max(0, post.delay),
    });
  }

  // A comment goes out with the first post of its thread, whatever its own
  // state says: a requeue and a move change only the first post, and a
  // platform without comments leaves them in the queue. Every comment can wait
  // some minutes for its turn, the whole thread is over after all of them.
  private asPublished(post: MediaUse, threads: Threads) {
    const thread = post.parentPostId ? threads.get(post.group) : undefined;
    if (!thread?.first) {
      return post;
    }
    const { publishedAt, publishDate } = thread.first;
    return {
      ...thread.first,
      publishedAt: new Date(
        (publishedAt || publishDate).getTime() + thread.delay * 60 * 1000
      ),
      deletedAt: post.deletedAt,
    };
  }

  private waits(post: MediaUse) {
    return (
      !post.deletedAt &&
      (post.state !== 'PUBLISHED' ||
        !!post.intervalInDays ||
        // a comment whose delay is not over yet
        (!!post.publishedAt && post.publishedAt > new Date()))
    );
  }

  // Why a file can go, or null while it can't. A live post that waits in the
  // queue, failed, is a draft or repeats keeps it (a template too, checked by
  // the callers). Otherwise the days count from the last publish, the last
  // deletion of a post or of the media, or the edit that took the file out of
  // a post; an upload no post ever used counts from its upload.
  private cleanupKind(
    media: CleanupMedia,
    posts: MediaUse[],
    days: number
  ): CleanupKind | null {
    if (posts.some((post) => this.waits(post))) {
      return null;
    }

    const moments = [
      ...posts.map(
        (post) => post.deletedAt || post.publishedAt || post.publishDate
      ),
      ...(media.detachedAt ? [media.detachedAt] : []),
      ...(media.deletedAt ? [media.deletedAt] : []),
    ].map((moment) => moment.getTime());
    const last = moments.length
      ? Math.max(...moments)
      : media.createdAt.getTime();
    if (last > Date.now() - days * 24 * 60 * 60 * 1000) {
      return null;
    }

    if (media.deletedAt) {
      return 'removed';
    }
    if (posts.some((post) => !post.deletedAt)) {
      return 'published';
    }
    if (posts.length) {
      return 'deleted';
    }
    return media.detachedAt ? 'detached' : 'unattached';
  }

  getMediaById(id: string) {
    return this._mediaRepository.getMediaById(id);
  }

  async generateImage(
    prompt: string,
    org: Organization,
    generatePromptFirst?: boolean
  ) {
    try {
      const generating = await this._subscriptionService.useCredit(
        org,
        'ai_images',
        async (creditId) => {
          if (generatePromptFirst) {
            prompt = await this._openAi.generatePromptForPicture(prompt);
            console.log('Prompt:', prompt);
          }
          return {
            output: await this._openAi.generateImage(prompt),
            creditId,
          };
        },
        !!process.env.STRIPE_PUBLISHABLE_KEY
      );

      return generating;
    } catch (err) {
      throw generationError(err);
    }
  }

  // Streams the remote body straight into storage: only the sniffing prefix
  // and a few upload parts are ever in memory, so a 1 GB video does not cost
  // 1 GB of heap
  async uploadFromUrl(org: string, url: string, adjust?: boolean) {
    let response: globalThis.Response;
    try {
      response = await fetch(url, {
        // @ts-ignore — undici option, not in lib.dom fetch types
        dispatcher: getSsrfSafeDispatcher(),
      });
    } catch (err) {
      // Network-level failure (DNS, connection refused, SSRF block, etc.) —
      // fetch rejects rather than returning a non-ok response. Keep the real
      // reason reachable for callers that want to surface it
      throw new BadRequestException('Failed to fetch URL', { cause: err });
    }
    if (!response.ok || !response.body) {
      throw new BadRequestException('Failed to fetch URL');
    }

    // Cheap early exit when the server declares the size; Content-Length may
    // be absent or wrong, so the stream cap below is what really enforces it.
    // The type isn't known yet (sniffed below), so this uses the largest cap
    const declaredSize = Number(response.headers.get('content-length'));
    if (declaredSize && declaredSize > getMaxSize('video/mp4')) {
      await response.body.cancel();
      throw new BadRequestException('File is too large.');
    }

    const uploaded = await uploadStreamToStorage(
      this.storage,
      response.body,
      declaredSize
    );
    return adjust
      ? this.saveUploadedFile(org, uploaded.originalname, uploaded.path)
      : this.saveFile(org, uploaded.originalname, uploaded.path);
  }

  saveFile(
    org: string,
    fileName: string,
    filePath: string,
    originalName?: string
  ) {
    return this._mediaRepository.saveFile(
      org,
      fileName,
      filePath,
      originalName
    );
  }

  createChunkedUpload(org: string, body: ChunkedUploadDto) {
    return this.chunks().create(org, body);
  }

  chunkedUploadStatus(org: string, id: string) {
    return this.chunks().status(org, id);
  }

  uploadChunk(
    org: string,
    id: string,
    part: number,
    sha256: string,
    body: Readable
  ) {
    return this.chunks().writePart(org, id, part, sha256, body);
  }

  completeChunkedUpload(org: string, id: string, sha256?: string) {
    return this.chunks().complete(org, id, sha256, (uploaded, originalName) =>
      this.saveFile(org, uploaded.filename, uploaded.path, originalName)
    );
  }

  abortChunkedUpload(org: string, id: string) {
    return this.chunks().abort(org, id);
  }

  private chunks() {
    if (!this.chunkedUpload) {
      throw new BadRequestException(
        'Uploading in parts is only available with the local storage.'
      );
    }
    return this.chunkedUpload;
  }

  private async removeStaleUploads() {
    try {
      await this.chunkedUpload?.removeStale();
    } catch (err) {
      console.error(
        'Could not remove the unfinished uploads:',
        (err as Error)?.message
      );
    }
  }

  // Saves an upload and, when a normalizer is configured, hands it to the
  // processing workflow; the caller polls getMediaStatus until it is ready
  async saveUploadedFile(
    org: string,
    fileName: string,
    filePath: string,
    originalName?: string
  ) {
    const media = await this.saveFile(org, fileName, filePath, originalName);
    const client = this._temporalService.client.getRawClient();
    if (
      !this.processor ||
      !PROCESSABLE[extname(fileName).toLowerCase()] ||
      !client
    ) {
      return media;
    }

    await this._mediaRepository.startProcessing(org, media.id);
    try {
      await client.workflow.start('processMediaWorkflow', {
        workflowId: `media_${media.id}`,
        taskQueue: 'main',
        args: [{ mediaId: media.id }],
        typedSearchAttributes: new TypedSearchAttributes([
          {
            key: organizationId,
            value: org,
          },
        ]),
      });
    } catch (err) {
      // no workflow means nothing will ever flip the status
      return this.releaseUnprocessed(org, media.id, media.name);
    }

    return { ...media, status: 'processing' };
  }

  // Lets go of a media the normalizer will not touch. A source the platforms
  // accept as-is (mp4, png, ...) becomes ready; one that only exists to be
  // converted (mov) is failed, since nothing downstream can use it
  private async releaseUnprocessed(org: string, id: string, name: string) {
    const convertOnly = !USABLE_AS_IS.has(extname(name).toLowerCase());
    await this._mediaRepository.finishProcessing(org, id, {
      ...(convertOnly
        ? { error: 'No media processor is available to convert this file' }
        : {}),
    });
    return this._mediaRepository.getMediaStatus(org, id);
  }

  // Upload widget (MCP Apps): the session id is what the model sees and polls,
  // the ticket is the credential the widget uploads with. It is handed to the
  // widget only, so it doesn't end up in the conversation
  async createUploadSession(org: string) {
    const sessionId = randomBytes(16).toString('hex');
    await ioRedis.set(`uploadSession:${sessionId}`, org, 'EX', 3600);
    return sessionId;
  }

  private async checkUploadSession(org: string, sessionId: string) {
    if ((await ioRedis.get(`uploadSession:${sessionId}`)) !== org) {
      throw new HttpException('Upload session not found or expired', 404);
    }
  }

  async createUploadTicket(org: string, sessionId: string) {
    await this.checkUploadSession(org, sessionId);
    const ticket = randomBytes(32).toString('hex');
    await ioRedis.set(
      `uploadTicket:${ticket}`,
      JSON.stringify({ org, sessionId }),
      'EX',
      600
    );
    return ticket;
  }

  // A ticket never outlives its session: the file is streamed to storage right
  // after this check, so an expired session has to be refused here
  async getUploadTicket(ticket: string) {
    const found = JSON.parse(
      (await ioRedis.get(`uploadTicket:${ticket}`)) || 'null'
    ) as { org: string; sessionId: string } | null;
    if (
      !found ||
      (await ioRedis.get(`uploadSession:${found.sessionId}`)) !== found.org
    ) {
      return null;
    }
    return found;
  }

  async saveUploadSessionFile(
    org: string,
    sessionId: string,
    fileName: string,
    filePath: string,
    originalName?: string,
    adjust?: boolean
  ) {
    await this.checkUploadSession(org, sessionId);
    const media = adjust
      ? await this.saveUploadedFile(org, fileName, filePath, originalName)
      : await this.saveFile(org, fileName, filePath, originalName);
    // a list, so parallel uploads of the same session can't overwrite each other
    await ioRedis.rpush(`uploadSessionMedia:${sessionId}`, media.id);
    await ioRedis.expire(`uploadSessionMedia:${sessionId}`, 3600);
    return media;
  }

  async getUploadSession(org: string, sessionId: string) {
    await this.checkUploadSession(org, sessionId);
    const list = await ioRedis.lrange(`uploadSessionMedia:${sessionId}`, 0, -1);
    return (
      await Promise.all(
        list.map((id) => this._mediaRepository.getMediaStatus(org, id))
      )
    ).filter((f) => f);
  }

  async getMediaStatus(org: string, id: string) {
    const media = await this._mediaRepository.getMediaStatus(org, id);
    if (!media) {
      throw new HttpException('Media not found', 404);
    }

    return media;
  }

  // What API and MCP callers see: a failed adjustment of a file the
  // platforms accept as-is is not a failed upload, the original stays in
  // place and is what gets published
  toUploadStatus(media: {
    id: string;
    name: string;
    path: string;
    status: string;
  }) {
    if (media.status !== 'failed') {
      return { id: media.id, path: media.path, status: media.status };
    }

    return USABLE_AS_IS.has(extname(media.name).toLowerCase())
      ? {
          id: media.id,
          path: media.path,
          status: 'ready',
          warning:
            'Adjustment failed, the original file was kept and will be used for publishing',
        }
      : {
          id: media.id,
          path: media.path,
          status: 'failed',
          error: 'Processing failed and the original file cannot be used',
        };
  }

  async getMediaUploadStatus(org: string, id: string) {
    return this.toUploadStatus(await this.getMediaStatus(org, id));
  }

  // The normalized file overwrites the original in place; only a container
  // change (mov -> mp4, jpeg -> jpg) lands under a new key. Either way the
  // polling side needs nothing but the media record to know where it is
  private normalizedName(name: string) {
    const ext = extname(name).toLowerCase();
    return `${name.slice(0, -ext.length)}.${PROCESSABLE[ext].ext}`;
  }

  // Returns the processor job id; when this process has nothing to run the
  // media (already marked processing by the upload) is released as ready, so
  // a worker without the processor configured never leaves an upload hanging
  async submitProcessing(mediaId: string) {
    const media = await this._mediaRepository.getMediaById(mediaId);
    if (!media) {
      return null;
    }

    const processable = PROCESSABLE[extname(media.name).toLowerCase()];
    if (
      !this.processor ||
      !processable ||
      !this.storage.signDownloadUrl ||
      !this.storage.signUploadUrl
    ) {
      await this.releaseUnprocessed(media.organizationId, media.id, media.name);
      return null;
    }

    const outputName = this.normalizedName(media.name);
    return this.processor.submit({
      version: 1,
      type: processable.type,
      reference: media.id,
      source: { url: await this.storage.signDownloadUrl(media.name) },
      output: {
        url: await this.storage.signUploadUrl(
          outputName,
          processable.contentType
        ),
        content_type: processable.contentType,
      },
      rules: processable.type === 'video' ? VIDEO_RULES : IMAGE_RULES,
      limits: LIMITS,
    });
  }

  // Returns true once the record is final. A transport error throws so the
  // activity retries the poll; a terminal answer from the queue or the service
  // marks the media failed and keeps the original usable
  async checkProcessing(mediaId: string, jobId: string) {
    const media = await this._mediaRepository.getMediaById(mediaId);
    if (!media) {
      return true;
    }

    // a retried activity after the record was already finalized must not
    // derive the output key a second time from the rewritten name
    if (media.status !== 'processing') {
      return true;
    }

    const org = media.organizationId;
    if (!this.processor) {
      await this.releaseUnprocessed(org, mediaId, media.name);
      return true;
    }

    const job = await this.processor.status(jobId);
    if (job.status === 'pending') {
      return false;
    }

    if (job.status === 'failed') {
      await this._mediaRepository.finishProcessing(org, mediaId, {
        error: job.error,
      });
      return true;
    }

    const { result } = job;
    if (
      !result ||
      !['completed', 'unchanged', 'failed'].includes(result.status)
    ) {
      await this._mediaRepository.finishProcessing(org, mediaId, {
        error: `Unexpected processor result: ${JSON.stringify(result).slice(
          0,
          500
        )}`,
      });
      return true;
    }

    if (result.status === 'failed') {
      // the stderr tail is the only way to know what ffmpeg objected to
      await this._mediaRepository.finishProcessing(org, mediaId, {
        error: [
          `${result.failure?.code || 'FAILED'}: ${
            result.failure?.message || ''
          }`,
          result.failure?.stderr_tail,
        ]
          .filter(Boolean)
          .join('\n')
          .slice(0, 4000),
      });
      return true;
    }

    if (result.status === 'unchanged') {
      await this._mediaRepository.finishProcessing(org, mediaId, {});
      return true;
    }

    const outputName = this.normalizedName(media.name);
    await this._mediaRepository.finishProcessing(org, mediaId, {
      name: outputName,
      path: media.path.slice(0, media.path.lastIndexOf('/') + 1) + outputName,
      fileSize: result.output?.bytes,
    });

    // a same-key output already replaced the original; a stray object after a
    // container change is harmless, so a failed delete never fails the media
    if (outputName !== media.name) {
      try {
        await this.storage.removeFile(media.name);
      } catch (err) {
        console.error(`Could not remove original media ${media.name}:`, err);
      }
    }
    return true;
  }

  async failProcessing(mediaId: string, error: string) {
    const media = await this._mediaRepository.getMediaById(mediaId);
    if (!media) {
      return;
    }

    return this._mediaRepository.finishProcessing(
      media.organizationId,
      mediaId,
      {
        error,
      }
    );
  }

  getMedia(org: string, page: number, search?: string) {
    return this._mediaRepository.getMedia(org, page, search);
  }

  saveMediaInformation(org: string, data: SaveMediaInformationDto) {
    return this._mediaRepository.saveMediaInformation(org, data);
  }

  getVideoOptions() {
    return this._videoManager.getAllVideos();
  }

  async generateVideoAllowed(org: Organization, type: string) {
    const video = this._videoManager.getVideoByName(type);
    if (!video) {
      throw new Error(`Video type ${type} not found`);
    }

    if (!video.trial && org.isTrailing) {
      throw new HttpException(
        `This video is not available in trial mode. To use it now, open ${process.env.FRONTEND_URL}/billing and click "End trial and pay now" (this charges the plan immediately). Only an admin or the super admin of the organization can end the trial and pay`,
        406
      );
    }

    return true;
  }

  private async validateVideoRequest(org: Organization, body: VideoDto) {
    const totalCredits = await this._subscriptionService.checkCredits(
      org,
      'ai_videos'
    );

    if (totalCredits.credits <= 0) {
      throw new SubscriptionException({
        action: AuthorizationActions.Create,
        section: Sections.VIDEOS_PER_MONTH,
      });
    }

    const video = this._videoManager.getVideoByName(body.type);
    if (!video) {
      throw new Error(`Video type ${body.type} not found`);
    }

    if (!video.trial && org.isTrailing) {
      throw new HttpException(
        `This video is not available in trial mode. To use it now, open ${process.env.FRONTEND_URL}/billing and click "End trial and pay now" (this charges the plan immediately). Only an admin or the super admin of the organization can end the trial and pay`,
        406
      );
    }

    await video.instance.processAndValidate(body.customParams);
    return video;
  }

  async generateVideo(org: Organization, body: VideoDto) {
    try {
      const video = await this.validateVideoRequest(org, body);

      const { media, creditId } = await this._subscriptionService.useCredit(
        org,
        'ai_videos',
        async (creditId) => {
          const loadedData = await video.instance.process(
            body.output,
            body.customParams
          );

          const file = await this.storage.uploadSimple(loadedData);
          return {
            media: await this.saveFile(org.id, file.split('/').pop(), file),
            creditId,
          };
        }
      );

      await this._subscriptionService.linkCreditsToMedia(
        org.id,
        [creditId],
        media.id
      );

      return media;
    } catch (err) {
      throw generationError(err);
    }
  }

  // Generating a video takes minutes, longer than an MCP request can stay open,
  // so the generation runs in a workflow and the caller polls its status by job id
  async startGenerateVideo(org: Organization, body: VideoDto) {
    // validated here as well as in the workflow so bad input fails before a job exists
    try {
      await this.validateVideoRequest(org, body);
    } catch (err) {
      throw generationError(err);
    }

    const client = this._temporalService.client.getRawClient();
    if (!client) {
      throw new HttpException('Video generation is not available', 503);
    }

    const jobId = `video_${org.id}_${makeId(10)}`;
    await client.workflow.start('generateVideoWorkflow', {
      workflowId: jobId,
      taskQueue: 'main',
      args: [
        {
          organizationId: org.id,
          body,
        },
      ],
      typedSearchAttributes: new TypedSearchAttributes([
        {
          key: organizationId,
          value: org.id,
        },
      ]),
    });

    return { jobId };
  }

  async getGenerateVideoStatus(
    org: Organization,
    jobId: string
  ): Promise<{
    status: 'pending' | 'completed' | 'failed';
    id?: string;
    path?: string;
    error?: string;
  }> {
    // the job id carries the organization, so one org can't poll another's job
    if (!jobId.startsWith(`video_${org.id}_`)) {
      throw new HttpException('Video job not found', 404);
    }

    const handle = await this._temporalService.client.getWorkflowHandle(jobId);
    let status: string;
    try {
      status = (await handle.describe()).status.name;
    } catch (err) {
      throw new HttpException('Video job not found', 404);
    }

    if (status === 'RUNNING') {
      return { status: 'pending' };
    }

    try {
      const media = (await handle.result()) as Awaited<
        ReturnType<MediaService['saveFile']>
      >;
      return { status: 'completed', id: media.id, path: media.path };
    } catch (err) {
      // the workflow failure wraps the activity failure which wraps the actual error
      let cause: any = err;
      while (cause?.cause && cause.cause !== cause) {
        cause = cause.cause;
      }
      return {
        status: 'failed',
        error: cause?.message || String(err),
      };
    }
  }

  async videoFunction(identifier: string, functionName: string, body: any) {
    const video = this._videoManager.getVideoByName(identifier);
    if (!video) {
      throw new Error(`Video with identifier ${identifier} not found`);
    }

    // @ts-ignore
    const functionToCall = video.instance[functionName];
    if (
      typeof functionToCall !== 'function' ||
      this._videoManager.checkAvailableVideoFunction(functionToCall)
    ) {
      throw new HttpException(
        `Function ${functionName} not found on video instance`,
        400
      );
    }

    return functionToCall(body);
  }
}
