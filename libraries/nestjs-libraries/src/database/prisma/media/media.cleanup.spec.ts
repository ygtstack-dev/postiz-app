import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { MediaService } from '@gitroom/nestjs-libraries/database/prisma/media/media.service';
import { MediaRepository } from '@gitroom/nestjs-libraries/database/prisma/media/media.repository';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import { MediaCleanupDto } from '@gitroom/nestjs-libraries/dtos/media/media.cleanup.dto';

const mockStorage = {
  isStoredUrl: (url: string) => url.startsWith('https://app.example/uploads/'),
  removeFile: jest.fn(),
  fileSize: jest.fn(),
};
const mockChunkedUpload = { removeStale: jest.fn() };
jest.mock('@gitroom/nestjs-libraries/upload/upload.factory', () => ({
  UploadFactory: {
    createStorage: () => mockStorage,
    createProcessor: () => ({}),
    createChunkedUpload: () => mockChunkedUpload,
  },
}));
jest.mock('@gitroom/nestjs-libraries/upload/custom.upload.validation', () => ({
  getMaxSize: () => 0,
  uploadStreamToStorage: jest.fn(),
}));
// the lock of the media cleanup, with SET EX NX the way Redis answers it and
// the script that deletes a lock only for its holder
const mockRedis = new Map<string, { value: string; until: number }>();
const mockEval = jest.fn((script: string, keys: number) => !!script && !!keys);
jest.mock('@gitroom/nestjs-libraries/redis/redis.service', () => ({
  ioRedis: {
    set: async (key: string, value: string, ...options: unknown[]) => {
      const held = mockRedis.get(key);
      if (options.includes('NX') && held && held.until > Date.now()) {
        return null;
      }
      const seconds = options[options.indexOf('EX') + 1];
      mockRedis.set(key, {
        value,
        until: options.includes('EX')
          ? Date.now() + Number(seconds) * 1000
          : Infinity,
      });
      return 'OK';
    },
    eval: async (script: string, keys: number, key: string, value: string) =>
      mockEval(script, keys) && mockRedis.get(key)?.value === value
        ? Number(mockRedis.delete(key))
        : 0,
  },
}));
jest.mock('@gitroom/helpers/utils/timer', () => ({
  timer: () => new Promise((resolve) => setImmediate(resolve)),
}));
const ticks = async (count = 10) => {
  for (let i = 0; i < count; i++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
};
jest.mock('@gitroom/nestjs-libraries/openai/openai.service', () => ({
  OpenaiService: class {},
}));
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/subscriptions/subscription.service',
  () => ({ SubscriptionService: class {} })
);
jest.mock('@gitroom/nestjs-libraries/videos/video.manager', () => ({
  VideoManager: class {},
}));
jest.mock(
  '@gitroom/backend/services/auth/permissions/permission.exception.class',
  () => ({
    AuthorizationActions: {},
    Sections: {},
    SubscriptionException: class {},
  }),
  { virtual: true }
);

const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY);

// the where clauses the repository sends, answered the way Prisma does
const matches = (record: any, where: any = {}): boolean =>
  Object.entries(where).every(([field, rule]: [string, any]) => {
    if (field === 'OR') {
      return rule.some((part: any) => matches(record, part));
    }
    if (field === 'AND') {
      return rule.every((part: any) => matches(record, part));
    }
    if (rule && typeof rule === 'object' && !(rule instanceof Date)) {
      if ('contains' in rule) {
        return String(record[field] ?? '').includes(rule.contains);
      }
      if ('none' in rule) {
        return !(record[field] || []).length;
      }
      if ('gt' in rule) {
        return record[field] > rule.gt;
      }
      if ('lte' in rule) {
        return record[field] !== null && record[field] <= rule.lte;
      }
      if ('in' in rule) {
        return rule.in.includes(record[field]);
      }
      if ('notIn' in rule) {
        return !rule.notIn.includes(record[field]);
      }
      if ('not' in rule) {
        return (record[field] ?? null) !== rule.not;
      }
      return matches(record[field] || {}, rule);
    }
    return (record[field] ?? null) === rule;
  });

const table = (rows: any[]) => ({
  rows,
  findMany: jest.fn(async ({ where, take, orderBy }: any = {}) => {
    const found = rows
      .filter((row) => matches(row, where))
      .map((row) => ({ ...row }));
    const [field] = Object.keys(orderBy || {});
    if (field) {
      found.sort((a, b) => (a[field] < b[field] ? -1 : 1));
    }
    return take ? found.slice(0, take) : found;
  }),
  findFirst: jest.fn(async ({ where }: any) => {
    const row = rows.find((one) => matches(one, where));
    return row ? { ...row } : null;
  }),
  findUnique: jest.fn(
    async ({ where }: any) => rows.find((row) => matches(row, where)) || null
  ),
  count: jest.fn(
    async ({ where }: any) => rows.filter((row) => matches(row, where)).length
  ),
  update: jest.fn(async ({ where, data }: any) => {
    const row = rows.find((one) => matches(one, where));
    if (!row) {
      throw new Error('Record to update not found');
    }
    for (const [field, value] of Object.entries<any>(data)) {
      row[field] =
        value && typeof value === 'object' && 'increment' in value
          ? row[field] + value.increment
          : value;
    }
    return row;
  }),
  updateMany: jest.fn(async ({ where, data }: any) => {
    const found = rows.filter((row) => matches(row, where));
    found.forEach((row) => Object.assign(row, data));
    return { count: found.length };
  }),
  upsert: jest.fn(async ({ where, create, update }: any) => {
    const row = rows.find((one) => matches(one, where));
    if (row) {
      return Object.assign(row, update);
    }
    const created = {
      enabled: false,
      days: 3,
      unattached: false,
      lastRunAt: null,
      lastDeleted: 0,
      lastFreedBytes: BigInt(0),
      totalFreedBytes: BigInt(0),
      ...create,
    };
    rows.push(created);
    return created;
  }),
});

const media = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  organizationId: 'org-a',
  path: `https://app.example/uploads/2026/12/01/${id}.mp4`,
  fileSize: 0,
  createdAt: daysAgo(30),
  thumbnail: null as string | null,
  deletedAt: null as Date | null,
  detachedAt: null as Date | null,
  userPicture: [] as unknown[],
  agencies: [] as unknown[],
  oauthApps: [] as unknown[],
  ...overrides,
});

const uses = (...items: { id: string; path: string }[]) =>
  JSON.stringify(items.map(({ id, path }) => ({ id, path })));

let postIds = 0;
const post = (overrides: Record<string, unknown> = {}) => ({
  id: `post-${++postIds}`,
  organizationId: 'org-a',
  group: `group-${postIds}`,
  parentPostId: null as string | null,
  delay: 0,
  state: 'PUBLISHED',
  publishDate: daysAgo(5),
  deletedAt: null as Date | null,
  publishedAt: null as Date | null,
  intervalInDays: null as number | null,
  image: '[]',
  settings: '{}',
  content: '',
  ...overrides,
});

const cleanup = (overrides: Record<string, unknown> = {}) => ({
  organizationId: 'org-a',
  enabled: true,
  days: 3,
  unattached: false,
  lastRunAt: null as Date | null,
  lastDeleted: 0,
  lastFreedBytes: BigInt(0),
  totalFreedBytes: BigInt(0),
  organization: { deletedAt: null as Date | null },
  ...overrides,
});

const setup = (data: {
  media: any[];
  posts?: any[];
  sets?: any[];
  signatures?: any[];
  cleanups?: any[];
  integrations?: any[];
  clippings?: any[];
}) => {
  const db = {
    media: table(data.media),
    post: table(data.posts || []),
    sets: table(data.sets || []),
    signatures: table(data.signatures || []),
    mediaCleanup: table(data.cleanups || [cleanup()]),
    integration: table(data.integrations || []),
    clipping: table(data.clippings || []),
  };
  const repository = new MediaRepository(
    { model: { media: db.media } } as any,
    { model: { post: db.post } } as any,
    { model: { sets: db.sets } } as any,
    { model: { signatures: db.signatures } } as any,
    { model: { mediaCleanup: db.mediaCleanup } } as any,
    { model: { integration: db.integration } } as any,
    { model: { clipping: db.clipping } } as any
  );
  const service = new MediaService(
    repository,
    {} as any,
    {} as any,
    {} as any,
    {} as any
  );
  const deleted = () =>
    db.media.rows.filter((row) => row.deletedAt).map((row) => row.id);
  return { service, db, deleted };
};

const removed = () => mockStorage.removeFile.mock.calls.map(([path]) => path);

describe('MediaService published media cleanup', () => {
  beforeEach(() => {
    mockRedis.clear();
    mockStorage.removeFile.mockReset().mockResolvedValue(undefined);
    mockStorage.fileSize.mockReset().mockResolvedValue(1000);
  });

  it('deletes the file of a media every post of which was published days ago', async () => {
    const episode = media('episode');
    const { service, db, deleted } = setup({
      media: [episode],
      posts: [
        post({ image: uses(episode) }),
        post({ image: uses(episode), publishDate: daysAgo(4) }),
      ],
    });

    await service.cleanupPublishedMedia();

    expect(removed()).toEqual([episode.path]);
    expect(deleted()).toEqual(['episode']);
    const [run] = db.mediaCleanup.rows;
    expect(run.lastRunAt).toBeInstanceOf(Date);
    expect(run.lastDeleted).toBe(1);
    expect(run.lastFreedBytes).toBe(BigInt(1000));
    expect(run.totalFreedBytes).toBe(BigInt(1000));
  });

  it('keeps a media a post in the queue, in error or in drafts still uses', async () => {
    const files = ['QUEUE', 'ERROR', 'DRAFT'].map((state) => media(state));
    const { service, deleted } = setup({
      media: files,
      posts: files.flatMap((file) => [
        post({ image: uses(file) }),
        post({ image: uses(file), state: file.id, publishDate: daysAgo(9) }),
      ]),
    });

    await service.cleanupPublishedMedia();

    expect(removed()).toEqual([]);
    expect(deleted()).toEqual([]);
  });

  // a requeue and a move change only the first post, the comments go out again
  // with it whatever their own state says
  describe('of a comment', () => {
    const thread = (first: object, comment: object) => [
      post({ id: 'z-first', group: 'thread', ...first }),
      post({
        id: 'a-comment',
        group: 'thread',
        parentPostId: 'z-first',
        ...comment,
      }),
    ];
    const picture = media('picture');

    it.each([
      ['waits to go out again', { state: 'QUEUE', publishDate: daysAgo(-7) }],
      ['repeats', { intervalInDays: 7 }],
      ['went out fewer days ago', { publishedAt: daysAgo(1) }],
    ])('is kept while its post %s', async (_name, first) => {
      const { service, deleted } = setup({
        media: [media('picture')],
        posts: thread(first, { image: uses(picture) }),
      });

      expect((await service.previewCleanup('org-a')).count).toBe(0);
      await service.cleanupPublishedMedia();

      expect(removed()).toEqual([]);
      expect(deleted()).toEqual([]);
    });

    it('is kept when its post is queued again while the cleanup runs', async () => {
      const posts = thread({}, { image: uses(picture) });
      const { service, db } = setup({ media: [media('picture')], posts });
      const read = db.mediaCleanup.findUnique.getMockImplementation()!;
      db.mediaCleanup.findUnique.mockImplementation(async (query: any) => {
        posts[0].state = 'QUEUE';
        return read(query);
      });

      await service.cleanupPublishedMedia();

      expect(removed()).toEqual([]);
    });

    it.each([
      ['has not gone out yet', 2 * 24 * 60, 5 * 24 * 60, []],
      ['went out days ago', 60, 60, [picture.path]],
    ])(
      'with a delay counts from when it %s',
      async (_name, before, own, expected) => {
        const { service } = setup({
          media: [media('picture')],
          posts: [
            ...thread({}, { id: 'b-comment', delay: before }),
            post({
              id: 'c-comment',
              group: 'thread',
              parentPostId: 'b-comment',
              state: 'QUEUE',
              delay: own,
              image: uses(picture),
            }),
          ],
        });

        expect((await service.previewCleanup('org-a')).count).toBe(
          expected.length
        );
        await service.cleanupPublishedMedia();

        expect(removed()).toEqual(expected);
      }
    );

    it('of another organization is kept until its delay is over', async () => {
      const { service, deleted } = setup({
        media: [media('picture')],
        posts: [
          post({ id: 'own', image: uses(picture) }),
          ...thread(
            { organizationId: 'org-b', publishedAt: daysAgo(1) },
            {
              organizationId: 'org-b',
              state: 'QUEUE',
              delay: 2 * 24 * 60,
              image: uses(picture),
            }
          ),
        ],
      });

      await service.cleanupPublishedMedia();

      expect(removed()).toEqual([]);
      expect(deleted()).toEqual([]);
    });

    it('goes with its post on a platform that takes no comments', async () => {
      const { service } = setup({
        media: [media('picture')],
        posts: thread({}, { image: uses(picture), state: 'QUEUE' }),
      });

      await service.cleanupPublishedMedia();

      expect(removed()).toEqual([picture.path]);
    });

    it('another organization publishes again is kept', async () => {
      const { service } = setup({
        media: [media('picture')],
        posts: [
          post({ image: uses(picture) }),
          ...thread(
            { organizationId: 'org-b', state: 'QUEUE' },
            { organizationId: 'org-b', image: uses(picture) }
          ),
        ],
      });

      await service.cleanupPublishedMedia();

      expect(removed()).toEqual([]);
    });
  });

  describe('of a cover', () => {
    const cover = (overrides = {}) =>
      media('cover', {
        path: 'https://app.example/uploads/2026/12/01/cover.jpg',
        ...overrides,
      });
    const published = () =>
      post({
        image: JSON.stringify([
          { ...media('episode-1'), thumbnail: cover().path },
        ]),
      });

    it.each([
      ['published with another video', {}, [published()]],
      ['deleted by hand', { deletedAt: daysAgo(9) }, []],
    ])(
      'a video of the library has is kept, also when %s',
      async (_name, state, posts) => {
        const { service } = setup({
          media: [
            cover(state),
            media('episode-2', { thumbnail: cover().path }),
          ],
          posts,
        });

        expect((await service.previewCleanup('org-a')).count).toBe(0);
        await service.cleanupPublishedMedia();

        expect(removed()).toEqual([]);
      }
    );

    it('goes once the video that had it is gone', async () => {
      const { service } = setup({
        media: [
          cover({ deletedAt: daysAgo(9) }),
          media('episode-2', {
            thumbnail: cover().path,
            deletedAt: daysAgo(1),
          }),
        ],
      });

      await service.cleanupPublishedMedia();

      expect(removed()).toEqual([cover().path]);
    });

    it('that is the picture of a channel is kept', async () => {
      const { service } = setup({
        media: [cover()],
        posts: [published()],
        integrations: [
          { organizationId: 'org-a', deletedAt: null, picture: cover().path },
        ],
      });

      expect((await service.previewCleanup('org-a')).count).toBe(0);
      await service.cleanupPublishedMedia();

      expect(removed()).toEqual([]);
    });
  });

  it('keeps a file a set of another organization names', async () => {
    const episode = media('episode');
    const { service } = setup({
      media: [episode],
      posts: [post({ image: uses(episode) })],
      sets: [{ organizationId: 'org-b', content: uses(episode) }],
    });

    await service.cleanupPublishedMedia();

    expect(removed()).toEqual([]);
  });

  it('keeps a media published fewer days ago than the setting', async () => {
    const episode = media('episode');
    const { service, deleted } = setup({
      media: [episode],
      posts: [
        post({ image: uses(episode), publishDate: daysAgo(9) }),
        post({ image: uses(episode), publishDate: daysAgo(2) }),
      ],
    });

    await service.cleanupPublishedMedia();

    expect(removed()).toEqual([]);
    expect(deleted()).toEqual([]);
  });

  it('never touches an upload no post uses, a picture or a file of another storage', async () => {
    const library = media('library');
    const avatar = media('avatar', { userPicture: [{ id: 'user-1' }] });
    const outside = media('outside', { path: 'https://cdn.other/a.mp4' });
    const { service, deleted } = setup({
      media: [library, avatar, outside],
      posts: [post({ image: uses(avatar, outside) })],
    });

    await service.cleanupPublishedMedia();

    expect(removed()).toEqual([]);
    expect(deleted()).toEqual([]);
  });

  it('deletes a media of published posts that were deleted days ago', async () => {
    const episode = media('episode');
    const { service, deleted } = setup({
      media: [episode],
      posts: [
        post({ image: uses(episode), deletedAt: daysAgo(4) }),
        post({ image: uses(episode), state: 'DRAFT', deletedAt: daysAgo(6) }),
      ],
    });

    await service.cleanupPublishedMedia();

    expect(removed()).toEqual([episode.path]);
    expect(deleted()).toEqual(['episode']);
  });

  it('deletes the file of posts deleted days ago before they were published', async () => {
    const episode = media('episode');
    const { service, deleted } = setup({
      media: [episode],
      posts: [
        post({ image: uses(episode), state: 'QUEUE', deletedAt: daysAgo(4) }),
        post({ image: uses(episode), state: 'DRAFT', deletedAt: daysAgo(6) }),
        post({ image: uses(episode), state: 'ERROR', deletedAt: daysAgo(9) }),
      ],
    });

    await service.cleanupPublishedMedia();

    expect(removed()).toEqual([episode.path]);
    expect(deleted()).toEqual(['episode']);
  });

  it('waits the days from the deletion of a post that was never published', async () => {
    const episode = media('episode');
    const { service, deleted } = setup({
      media: [episode],
      posts: [
        post({ image: uses(episode), state: 'QUEUE', deletedAt: daysAgo(2) }),
        post({ image: uses(episode), state: 'DRAFT', deletedAt: daysAgo(9) }),
      ],
    });

    await service.cleanupPublishedMedia();

    expect(removed()).toEqual([]);
    expect(deleted()).toEqual([]);
  });

  it('deletes a file taken out of its post days ago', async () => {
    const replaced = media('replaced', { detachedAt: daysAgo(4) });
    const { service, deleted } = setup({ media: [replaced] });

    await service.cleanupPublishedMedia();

    expect(removed()).toEqual([replaced.path]);
    expect(deleted()).toEqual(['replaced']);
  });

  it('waits the days from when a file was taken out of its post', async () => {
    const recent = media('recent', { detachedAt: daysAgo(2) });
    const published = media('published', { detachedAt: daysAgo(1) });
    const { service, deleted } = setup({
      media: [recent, published],
      posts: [post({ image: uses(published), publishDate: daysAgo(10) })],
    });

    await service.cleanupPublishedMedia();

    expect(removed()).toEqual([]);
    expect(deleted()).toEqual([]);
  });

  it('keeps a file taken out of a post while a live post or a template uses it', async () => {
    const queued = media('queued', { detachedAt: daysAgo(9) });
    const template = media('template', { detachedAt: daysAgo(9) });
    const { service, deleted } = setup({
      media: [queued, template],
      posts: [post({ image: uses(queued), state: 'QUEUE' })],
      sets: [{ organizationId: 'org-a', content: uses(template) }],
    });

    await service.cleanupPublishedMedia();

    expect(removed()).toEqual([]);
    expect(deleted()).toEqual([]);
  });

  it('deletes an upload no post ever used only when the organization asked for it', async () => {
    const old = media('old', { createdAt: daysAgo(10) });
    const fresh = media('fresh', { createdAt: daysAgo(2) });
    const avatar = media('avatar', { userPicture: [{ id: 'user-1' }] });
    const template = media('template');
    const { service, deleted } = setup({
      media: [old, fresh, avatar, template],
      signatures: [
        { organizationId: 'org-a', deletedAt: null, content: uses(template) },
      ],
      cleanups: [cleanup({ unattached: true })],
    });

    await service.cleanupPublishedMedia();

    expect(removed()).toEqual([old.path]);
    expect(deleted()).toEqual(['old']);
  });

  it('keeps a video while clips are cut out of it', async () => {
    const cut = media('cut', { createdAt: daysAgo(10) });
    const done = media('done', { createdAt: daysAgo(10) });
    const { service, db, deleted } = setup({
      media: [cut, done],
      clippings: [
        { organizationId: 'org-a', url: cut.path, status: 'rendering' },
        { organizationId: 'org-a', url: done.path, status: 'completed' },
        { organizationId: 'org-a', url: done.path, status: 'failed' },
      ],
      cleanups: [cleanup({ unattached: true })],
    });

    await service.cleanupPublishedMedia();
    expect(deleted()).toEqual(['done']);

    // one that starts after the list of the files was made
    db.clipping.findMany.mockResolvedValue([]);
    db.mediaCleanup.rows[0].lastRunAt = null;
    await service.cleanupPublishedMedia();
    expect(deleted()).toEqual(['done']);
  });

  it('cleans an organization once a day', async () => {
    const episode = media('episode');
    const { service, db, deleted } = setup({
      media: [episode],
      posts: [post({ image: uses(episode) })],
      cleanups: [
        cleanup({ lastRunAt: new Date(Date.now() - 23.5 * 60 * 60 * 1000) }),
      ],
    });

    await service.cleanupPublishedMedia();
    expect(deleted()).toEqual([]);

    db.mediaCleanup.rows[0].lastRunAt = new Date(
      Date.now() - (24 * 60 - 5) * 60 * 1000
    );
    await service.cleanupPublishedMedia();
    expect(deleted()).toEqual(['episode']);
  });

  it('counts the days from when the post was really published', async () => {
    const episode = media('episode');
    const { service, deleted } = setup({
      media: [episode],
      posts: [
        post({
          image: uses(episode),
          publishDate: daysAgo(10),
          publishedAt: daysAgo(1),
        }),
      ],
    });

    await service.cleanupPublishedMedia();

    expect(deleted()).toEqual([]);
  });

  it('leaves a media a new post took while the cleanup ran', async () => {
    const episode = media('episode');
    const { service, db, deleted } = setup({
      media: [episode],
      posts: [post({ image: uses(episode) })],
    });
    const read = db.post.findMany.getMockImplementation()!;
    db.post.findMany.mockImplementationOnce(async (query: any) => {
      const found = await read(query);
      db.post.rows.push(post({ state: 'QUEUE', image: uses(episode) }));
      return found;
    });

    await service.cleanupPublishedMedia();

    expect(removed()).toEqual([]);
    expect(deleted()).toEqual([]);
  });

  it('keeps a file a save puts in a queued post while the cleanup waits for it', async () => {
    const episode = media('episode');
    const { service, db, deleted } = setup({
      media: [episode],
      posts: [post({ image: uses(episode) })],
    });
    let save!: () => void;
    const saving = service.holdMediaCleanup(
      'org-a',
      () => new Promise<void>((resolve) => (save = resolve))
    );

    const cleaning = service.cleanupPublishedMedia();
    await ticks();
    db.post.rows.push(post({ state: 'QUEUE', image: uses(episode) }));
    save();
    await Promise.all([saving, cleaning]);

    expect(removed()).toEqual([]);
    expect(deleted()).toEqual([]);
  });

  // the clock jumps ahead, as when a query of the holder takes that long
  const later = (seconds: number) => {
    const now = Date.now.bind(Date);
    return jest
      .spyOn(Date, 'now')
      .mockImplementation(() => now() + seconds * 1000);
  };

  it('does not delete with an answer older than its lock', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const episode = media('episode');
    const { service, db, deleted } = setup({
      media: [episode],
      posts: [post({ image: uses(episode) })],
    });
    const read = db.post.findMany.getMockImplementation()!;
    let clock: jest.SpyInstance | undefined;
    db.post.findMany.mockImplementation(async (query: any) => {
      const found = await read(query);
      if (!query.take && !clock) {
        clock = later(31);
        // a save that no longer has to wait
        await service.holdMediaCleanup('org-a', async () => {
          db.post.rows.push(post({ state: 'QUEUE', image: uses(episode) }));
        });
      }
      return found;
    });

    await service.cleanupPublishedMedia();
    clock!.mockRestore();

    expect(removed()).toEqual([]);
    expect(deleted()).toEqual([]);
  });

  it('goes on once the lock of a save that died has ended', async () => {
    const episode = media('episode');
    const { service, deleted } = setup({
      media: [episode],
      posts: [post({ image: uses(episode) })],
    });
    service.holdMediaCleanup('org-a', () => new Promise(() => undefined));
    await ticks();

    const clock = later(31);
    await service.cleanupPublishedMedia();
    clock.mockRestore();

    expect(deleted()).toEqual(['episode']);
  });

  it('leaves the lock of the next holder when its own has ended', async () => {
    const { service } = setup({ media: [] });
    let finish!: () => void;
    const late = service.holdMediaCleanup(
      'org-a',
      () => new Promise<void>((resolve) => (finish = resolve))
    );
    await ticks();
    const clock = later(31);
    service.holdMediaCleanup('org-a', () => new Promise(() => undefined));
    await ticks();

    finish();
    await late;
    clock.mockRestore();

    expect(mockRedis.size).toBe(1);
  });

  it('gives its lock back with a script that compares the holder', async () => {
    const { service } = setup({ media: [] });
    mockEval.mockClear();

    await service.holdMediaCleanup('org-a', async () => 'saved');

    expect(mockRedis.size).toBe(0);
    expect(mockEval).toHaveBeenCalledWith(
      "return redis.call('get', KEYS[1]) == ARGV[1] and redis.call('del', KEYS[1])",
      1
    );
  });

  it('takes no lock while the cleanup of the organization is off', async () => {
    const { service } = setup({
      media: [],
      cleanups: [cleanup({ enabled: false })],
    });
    const lock = jest.spyOn(ioRedis, 'set');

    expect(await service.holdMediaCleanup('org-a', async () => 'saved')).toBe(
      'saved'
    );
    expect(await service.holdMediaCleanup('org-b', async () => 'saved')).toBe(
      'saved'
    );
    expect(lock).not.toHaveBeenCalled();
    lock.mockRestore();
  });

  it('counts what a run deleted before it broke off, and runs again', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const files = ['first', 'second', 'third'].map((id) => media(id));
    mockStorage.fileSize.mockResolvedValue(100);
    const { service, db, deleted } = setup({
      media: files,
      posts: [post({ image: uses(...files) })],
    });
    db.media.updateMany
      .mockImplementationOnce(db.media.updateMany.getMockImplementation()!)
      .mockRejectedValueOnce(new Error('connection lost'));

    await service.cleanupPublishedMedia();

    expect(deleted()).toEqual(['first']);
    expect(db.mediaCleanup.rows[0]).toMatchObject({
      lastRunAt: null,
      totalFreedBytes: BigInt(100),
    });

    await service.cleanupPublishedMedia();
    expect(deleted()).toEqual(['first', 'second', 'third']);
    expect(db.mediaCleanup.rows[0]).toMatchObject({
      lastDeleted: 2,
      totalFreedBytes: BigInt(300),
    });
  });

  it.each(['set', 'eval'])(
    'does not hold a save when Redis gives no answer to %s',
    async (command) => {
      jest.spyOn(console, 'error').mockImplementation(() => undefined);
      jest
        .spyOn(ioRedis as any, command)
        .mockImplementationOnce(() => new Promise(() => undefined));
      jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
      const { service } = setup({});

      const saved = service.holdMediaCleanup('org-a', async () => 'saved');
      await jest.advanceTimersByTimeAsync(5000);
      jest.useRealTimers();

      expect(
        await Promise.race([
          saved,
          new Promise((resolve) => setImmediate(() => resolve('waits'))),
        ])
      ).toBe('saved');
    }
  );

  it('lets a save wait until the cleanup removed the file it looks at', async () => {
    const episode = media('episode');
    const { service, db } = setup({
      media: [episode],
      posts: [post({ image: uses(episode) })],
    });
    const events: string[] = [];
    mockStorage.removeFile.mockImplementation(async () => {
      events.push('removed');
    });
    let saving: Promise<void> | undefined;
    const read = db.post.findMany.getMockImplementation()!;
    db.post.findMany.mockImplementation(async (query: any) => {
      if (!query.take && !saving) {
        saving = service.holdMediaCleanup('org-a', async () => {
          events.push('saved');
        });
        await ticks();
      }
      return read(query);
    });

    await service.cleanupPublishedMedia();
    await saving;

    expect(events).toEqual(['removed', 'saved']);
  });

  it('waits the days from a file taken out of its post while the cleanup ran', async () => {
    const episode = media('episode', { detachedAt: daysAgo(5) });
    const { service, db, deleted } = setup({ media: [episode] });
    const read = db.post.findMany.getMockImplementation()!;
    db.post.findMany.mockImplementationOnce(async (query: any) => {
      const found = await read(query);
      db.media.rows[0].detachedAt = new Date();
      return found;
    });

    await service.cleanupPublishedMedia();

    expect(removed()).toEqual([]);
    expect(deleted()).toEqual([]);
  });

  it('marks a file taken out of a post by its id or by its path', async () => {
    const byId = media('by-id');
    const byPath = media('by-path');
    const untouched = media('untouched');
    const ofOrgB = media('of-org-b', {
      organizationId: 'org-b',
      path: byPath.path,
    });
    const { service, db } = setup({ media: [byId, byPath, untouched, ofOrgB] });

    await service.markDetached(
      'org-a',
      ['by-id', 'agent-own-id'],
      [byPath.path]
    );

    const detached = db.media.rows
      .filter((row) => row.detachedAt)
      .map((row) => row.id);
    expect(detached).toEqual(['by-id', 'by-path']);
  });

  it('leaves the file of a media the library deleted while the cleanup ran', async () => {
    const episode = media('episode');
    const { service, db } = setup({
      media: [episode],
      posts: [post({ image: uses(episode) })],
    });
    const read = db.post.findMany.getMockImplementation()!;
    db.post.findMany.mockImplementationOnce(async (query: any) => {
      const found = await read(query);
      db.media.rows[0].deletedAt = daysAgo(0);
      return found;
    });

    await service.cleanupPublishedMedia();

    expect(removed()).toEqual([]);
    expect(db.mediaCleanup.rows[0].lastDeleted).toBe(0);
  });

  it('waits the days from the deletion of a post', async () => {
    const episode = media('episode');
    const { service, deleted } = setup({
      media: [episode],
      posts: [post({ image: uses(episode), deletedAt: daysAgo(1) })],
    });

    await service.cleanupPublishedMedia();

    expect(deleted()).toEqual([]);
  });

  it('keeps a media a set or a signature uses', async () => {
    const inSet = media('in-set');
    const inSignature = media('in-signature');
    const { service, deleted } = setup({
      media: [inSet, inSignature],
      posts: [post({ image: uses(inSet, inSignature) })],
      sets: [
        {
          organizationId: 'org-a',
          content: JSON.stringify({ posts: [{ image: [inSet] }] }),
        },
      ],
      signatures: [
        {
          organizationId: 'org-a',
          deletedAt: null,
          content: `<p><img src="${inSignature.path}"></p>`,
        },
      ],
    });

    await service.cleanupPublishedMedia();

    expect(deleted()).toEqual([]);
  });

  it('keeps a media of a post that is published again and again', async () => {
    const episode = media('episode');
    const { service, deleted } = setup({
      media: [episode],
      posts: [post({ image: uses(episode), intervalInDays: 7 })],
    });

    await service.cleanupPublishedMedia();

    expect(deleted()).toEqual([]);
  });

  it('finds a media in the settings and the text of a post', async () => {
    const thumbnail = media('thumbnail', {
      path: 'https://app.example/uploads/2026/12/01/thumbnail.jpg',
    });
    const inline = media('inline');
    const { service, deleted } = setup({
      media: [thumbnail, inline],
      posts: [
        post({ image: uses(thumbnail, inline) }),
        post({
          state: 'QUEUE',
          settings: JSON.stringify({ thumbnail: { path: thumbnail.path } }),
        }),
        post({ state: 'QUEUE', content: `<img src="${inline.path}">` }),
      ],
    });

    await service.cleanupPublishedMedia();

    expect(deleted()).toEqual([]);
  });

  it('keeps the organizations apart', async () => {
    const shared = media('shared');
    const onlyElsewhere = media('only-elsewhere');
    const ofOrgB = media('of-org-b', { organizationId: 'org-b' });
    const { service, db, deleted } = setup({
      media: [shared, onlyElsewhere, ofOrgB],
      posts: [
        post({ image: uses(shared) }),
        post({ organizationId: 'org-b', state: 'QUEUE', image: uses(shared) }),
        post({ organizationId: 'org-b', image: uses(onlyElsewhere, ofOrgB) }),
      ],
      cleanups: [
        cleanup(),
        cleanup({ organizationId: 'org-b', enabled: false }),
      ],
    });

    // org-b still publishes the file of org-a, it named its address
    await service.cleanupPublishedMedia();

    expect(deleted()).toEqual([]);

    db.post.rows.find((row) => row.state === 'QUEUE')!.state = 'PUBLISHED';
    db.mediaCleanup.rows[0].lastRunAt = daysAgo(1);
    await service.cleanupPublishedMedia();

    expect(deleted()).toEqual(['shared']);
  });

  it('stops when the organization turns it off or changes it while it runs', async () => {
    const files = ['one', 'two', 'three'].map((id) => media(id));
    const off = setup({
      media: files,
      posts: [post({ image: uses(...files) })],
    });
    mockStorage.removeFile.mockImplementationOnce(async () => {
      off.db.mediaCleanup.rows[0].enabled = false;
    });

    await off.service.cleanupPublishedMedia();

    expect(off.deleted()).toEqual(['one']);
    expect(off.db.mediaCleanup.rows[0].lastDeleted).toBe(1);

    const later = ['one', 'two', 'three'].map((id) => media(id));
    const longer = setup({
      media: later,
      posts: [post({ image: uses(...later) })],
    });
    mockStorage.removeFile.mockImplementationOnce(async () => {
      longer.db.mediaCleanup.rows[0].days = 30;
    });

    await longer.service.cleanupPublishedMedia();

    expect(longer.deleted()).toEqual(['one']);
  });

  it('frees the file of a media deleted by hand once the days passed', async () => {
    const deletedAt = daysAgo(4);
    const old = media('old', { deletedAt });
    const recent = media('recent', { deletedAt: daysAgo(1) });
    const queued = media('queued', { deletedAt });
    const gone = media('gone', { deletedAt });
    mockStorage.fileSize.mockImplementation(async (path: string) =>
      path === gone.path ? undefined : 1000
    );
    const { service, db } = setup({
      media: [old, recent, queued, gone],
      posts: [
        post({ image: uses(old, recent), publishDate: daysAgo(9) }),
        post({ image: uses(queued), state: 'QUEUE' }),
      ],
    });

    expect(await service.previewCleanup('org-a')).toMatchObject({
      count: 1,
      bytes: 1000,
      groups: { removed: { count: 1, bytes: 1000 } },
    });
    await service.cleanupPublishedMedia();

    expect(removed()).toEqual([old.path]);
    expect(db.media.rows[0].deletedAt).toBe(deletedAt);
    expect(db.mediaCleanup.rows[0].lastDeleted).toBe(1);
  });

  it('keeps a file that became a picture while the cleanup ran', async () => {
    const episode = media('episode');
    const { service, db, deleted } = setup({
      media: [episode],
      posts: [post({ image: uses(episode) })],
    });
    const read = db.post.findMany.getMockImplementation()!;
    db.post.findMany.mockImplementationOnce(async (query: any) => {
      const found = await read(query);
      db.media.rows[0].userPicture = [{ id: 'user-1' }];
      return found;
    });

    await service.cleanupPublishedMedia();

    expect(removed()).toEqual([]);
    expect(deleted()).toEqual([]);
  });

  it('keeps the media row deleted when its file cannot be removed', async () => {
    const episode = media('episode');
    mockStorage.removeFile.mockRejectedValue(new Error('EACCES'));
    const { service, db, deleted } = setup({
      media: [episode],
      posts: [post({ image: uses(episode) })],
    });

    await service.cleanupPublishedMedia();

    expect(deleted()).toEqual(['episode']);
    expect(db.mediaCleanup.rows[0].lastDeleted).toBe(1);
    expect(db.mediaCleanup.rows[0].lastFreedBytes).toBe(BigInt(0));
  });

  it('previews the count and size without deleting anything', async () => {
    const old = media('old', { fileSize: 300 });
    const recent = media('recent');
    mockStorage.fileSize.mockImplementation(async (path: string) =>
      path === old.path ? undefined : 2000
    );
    const { service, deleted } = setup({
      media: [old, recent],
      posts: [
        post({ image: uses(old), publishDate: daysAgo(20) }),
        post({ image: uses(recent), publishDate: daysAgo(5) }),
      ],
    });

    expect(await service.previewCleanup('org-a')).toEqual(
      expect.objectContaining({ count: 2, bytes: 2300 })
    );
    expect(await service.previewCleanup('org-a', 10)).toEqual(
      expect.objectContaining({ count: 1, bytes: 300 })
    );
    expect(removed()).toEqual([]);
    expect(deleted()).toEqual([]);
  });

  it('finds the files a post names by their id only, by their path only or by a path they share', async () => {
    const byId = media('by-id');
    const byPath = media('by-path');
    const shared = [media('first'), media('second')];
    shared[1].path = shared[0].path;
    const sameName = media('same-name', {
      path: byPath.path.replace('/12/01/', '/11/01/'),
      createdAt: daysAgo(30),
    });
    const { service } = setup({
      media: [byId, byPath, ...shared, sameName],
      posts: [
        post({ image: JSON.stringify([{ id: 'by-id', path: 'elsewhere' }]) }),
        post({ content: `<p><img src="${byPath.path}?v=1"></p>` }),
        post({ settings: JSON.stringify({ cover: shared[0].path }) }),
      ],
    });

    const { groups } = await service.previewCleanup('org-a');

    expect(groups.published.count).toBe(4);
    expect(groups.unattached.count).toBe(1);
  });

  it('previews each kind of file, and the unused uploads only when they are cleaned', async () => {
    mockStorage.fileSize.mockResolvedValue(100);
    const published = media('published');
    const deletedPost = media('deleted-post');
    const replaced = media('replaced', { detachedAt: daysAgo(4) });
    const library = media('library', { createdAt: daysAgo(10) });
    const { service, db } = setup({
      media: [published, deletedPost, replaced, library],
      posts: [
        post({ image: uses(published) }),
        post({
          image: uses(deletedPost),
          state: 'QUEUE',
          deletedAt: daysAgo(5),
        }),
      ],
    });

    const groups = {
      published: { count: 1, bytes: 100 },
      deleted: { count: 1, bytes: 100 },
      detached: { count: 1, bytes: 100 },
      removed: { count: 0, bytes: 0 },
      unattached: { count: 1, bytes: 100 },
    };
    expect(await service.previewCleanup('org-a')).toEqual({
      count: 3,
      bytes: 300,
      groups,
    });

    db.mediaCleanup.rows[0].unattached = true;
    expect(await service.previewCleanup('org-a')).toEqual({
      count: 4,
      bytes: 400,
      groups,
    });
  });

  it('reads the posts, sets and signatures once for all the files', async () => {
    const files = ['one', 'two', 'three'].map((id) => media(id));
    const { service, db } = setup({
      media: files,
      posts: [post({ image: uses(...files) })],
    });

    expect(await service.previewCleanup('org-a')).toEqual(
      expect.objectContaining({ count: 3 })
    );
    expect(db.post.findMany).toHaveBeenCalledTimes(1);
    expect(db.sets.findMany).toHaveBeenCalledTimes(1);
    expect(db.signatures.findMany).toHaveBeenCalledTimes(1);
  });

  it('answers the defaults until the organization saves a choice', async () => {
    const { service } = setup({ media: [], cleanups: [] });

    expect(await service.getCleanup('org-a')).toEqual({
      enabled: false,
      days: 3,
      unattached: false,
      lastRunAt: null,
      lastDeleted: 0,
      lastFreedBytes: 0,
      totalFreedBytes: 0,
    });
    expect(
      await service.saveCleanup('org-a', { enabled: true, days: 7 })
    ).toEqual(
      expect.objectContaining({ enabled: true, days: 7, unattached: false })
    );
    expect(
      await service.saveCleanup('org-a', {
        enabled: true,
        days: 7,
        unattached: true,
      })
    ).toEqual(expect.objectContaining({ unattached: true }));
    expect(
      await service.saveCleanup('org-a', { enabled: false, days: 7 })
    ).toEqual(expect.objectContaining({ enabled: false, unattached: true }));
  });
});

describe('MediaService unfinished uploads', () => {
  beforeEach(() => {
    mockChunkedUpload.removeStale.mockReset().mockResolvedValue(undefined);
  });

  it('are removed once a cleanup, also when no organization turned it on', async () => {
    const { service } = setup({ media: [], posts: [] });

    await service.cleanupPublishedMedia();
    await service.cleanupPublishedMedia('org-9');

    expect(mockChunkedUpload.removeStale).toHaveBeenCalledTimes(1);
  });

  it('that can not be removed do not stop the cleanup', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    mockChunkedUpload.removeStale.mockRejectedValue(new Error('disk error'));
    const { service } = setup({ media: [], posts: [] });

    await expect(service.cleanupPublishedMedia()).resolves.toBeNull();
    expect(error).toHaveBeenCalledWith(expect.any(String), 'disk error');
    error.mockRestore();
  });
});

describe('MediaService.unavailableMedia', () => {
  it('names the media deleted from the library whose file is gone', async () => {
    const gone = media('gone', { deletedAt: daysAgo(1) });
    const kept = media('kept', { deletedAt: daysAgo(1) });
    const live = media('live');
    const other = media('other', {
      organizationId: 'org-b',
      deletedAt: daysAgo(1),
    });
    mockStorage.fileSize.mockImplementation(async (path: string) =>
      path === kept.path ? 10 : undefined
    );
    const { service } = setup({ media: [gone, kept, live, other] });

    expect(
      await service.unavailableMedia('org-a', ['gone', 'kept', 'live', 'other'])
    ).toEqual(['gone']);
  });

  it('names a deleted media a post names only by its path', async () => {
    const gone = media('gone', { deletedAt: daysAgo(1) });
    const kept = media('kept', { deletedAt: daysAgo(1) });
    const live = media('live');
    mockStorage.fileSize.mockImplementation(async (path: string) =>
      path === kept.path ? 10 : undefined
    );
    const { service } = setup({ media: [gone, kept, live] });

    expect(
      await service.unavailableMedia(
        'org-a',
        ['agent-own-id'],
        [gone.path, kept.path, live.path]
      )
    ).toEqual(['gone']);
  });

  it('names a file another organization cleaned by its path only', async () => {
    mockStorage.fileSize.mockReset().mockResolvedValue(undefined);
    const gone = media('gone', {
      organizationId: 'org-b',
      deletedAt: daysAgo(1),
    });
    const { service } = setup({ media: [gone] });

    expect(await service.unavailableMedia('org-a', [], [gone.path])).toEqual([
      'gone',
    ]);
    expect(await service.unavailableMedia('org-a', ['gone'], [])).toEqual([]);
  });

  it('trusts a deleted media while the storage does not answer', async () => {
    const gone = media('gone', { deletedAt: daysAgo(1) });
    mockStorage.fileSize.mockRejectedValue(new Error('timeout'));
    const { service } = setup({ media: [gone] });

    expect(await service.unavailableMedia('org-a', ['gone'])).toEqual([]);
  });
});

describe('MediaCleanupDto', () => {
  const errorsOf = async (body: Record<string, unknown>) =>
    (await validate(plainToInstance(MediaCleanupDto, body))).map(
      (e) => e.property
    );

  it('takes a switch and a number of days', async () => {
    expect(await errorsOf({ enabled: true, days: 3 })).toEqual([]);
    expect(await errorsOf({ enabled: false, days: 365 })).toEqual([]);
    expect(
      await errorsOf({ enabled: true, days: 3, unattached: true })
    ).toEqual([]);
  });

  it('refuses no days, a fraction, more than a year and a text switch', async () => {
    expect(await errorsOf({ enabled: true, days: 0 })).toEqual(['days']);
    expect(await errorsOf({ enabled: true, days: 1.5 })).toEqual(['days']);
    expect(await errorsOf({ enabled: true, days: 366 })).toEqual(['days']);
    expect(await errorsOf({ enabled: 'yes', days: 3 })).toEqual(['enabled']);
    expect(
      await errorsOf({ enabled: true, days: 3, unattached: 'yes' })
    ).toEqual(['unattached']);
  });
});
