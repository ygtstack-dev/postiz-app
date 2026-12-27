import { FacebookProvider } from '@gitroom/nestjs-libraries/integrations/social/facebook.provider';
import { FacebookDto } from '@gitroom/nestjs-libraries/dtos/posts/providers-settings/facebook.dto';
import {
  BadBody,
  SocialAbstract,
  UnknownOutcome,
} from '@gitroom/nestjs-libraries/integrations/social.abstract';
import { plainToInstance } from 'class-transformer';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { validateSync } from 'class-validator';

const mockTimer = jest.fn((_ms: number) => Promise.resolve());
jest.mock('@gitroom/helpers/utils/timer', () => ({
  timer: (ms: number) => mockTimer(ms),
}));

const box = (type: string, payload: Buffer) => {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(payload.length + 8, 0);
  header.write(type, 4, 'latin1');
  return Buffer.concat([header, payload]);
};

const mp4 = (seconds: number, moovAtEnd = false) => {
  const timescale = 1000;
  const mvhd = Buffer.alloc(100);
  mvhd.writeUInt32BE(0, 0);
  mvhd.writeUInt32BE(timescale, 12);
  mvhd.writeUInt32BE(Math.round(seconds * timescale), 16);
  const ftyp = box('ftyp', Buffer.from('isom\0\0\0\0isomavc1', 'latin1'));
  const moov = box('moov', box('mvhd', mvhd));
  const mdat = box('mdat', Buffer.alloc(4096, 7));
  return moovAtEnd
    ? Buffer.concat([ftyp, mdat, moov])
    : Buffer.concat([ftyp, moov, mdat]);
};

const VIDEO_URL = 'https://cdn.test/uploads/episode.mp4';
const GRAPH = 'https://graph.facebook.com/v25.0';

type Call = { url: URL; method: string; headers: any; body: any };

const graphError = (code: number, subcode?: number, message = 'error') =>
  new Response(
    JSON.stringify({
      error: {
        message,
        type: 'OAuthException',
        code,
        ...(subcode ? { error_subcode: subcode } : {}),
      },
    }),
    { status: 400 }
  );

const mockMeta = (
  file: Buffer | undefined,
  overrides: {
    start?: () => Response;
    finish?: () => Response;
    readAfterFinish?: (attempt: number) => Response;
    thumbnail?: () => Response;
    captionsList?: () => Response;
    captionsUpload?: (body: FormData) => Response;
    videoStatus?: () => Response;
  } = {}
) => {
  const calls: Call[] = [];
  let finished = false;
  let readsAfterFinish = 0;

  global.fetch = jest.fn(async (input: any, init: any = {}) => {
    const url = new URL(String(input));
    const method = init.method || 'GET';
    calls.push({ url, method, headers: init.headers || {}, body: init.body });

    if (url.href === VIDEO_URL) {
      if (!file) {
        return new Response('not found', { status: 404 });
      }
      if (method === 'HEAD') {
        return new Response(null, {
          status: 200,
          headers: { 'content-length': String(file.length) },
        });
      }
      const [start, end] = init.headers.Range.replace('bytes=', '')
        .split('-')
        .map(Number);
      return new Response(file.subarray(start, end + 1), { status: 206 });
    }

    if (url.pathname === '/v25.0/page-1/video_reels') {
      if (url.searchParams.get('upload_phase') === 'start') {
        return overrides.start
          ? overrides.start()
          : new Response(
              JSON.stringify({
                video_id: 'reel-1',
                upload_url:
                  'https://rupload.facebook.com/video-upload/v25.0/reel-1',
              }),
              { status: 200 }
            );
      }
      finished = true;
      return overrides.finish
        ? overrides.finish()
        : new Response(JSON.stringify({ success: true }), { status: 200 });
    }

    if (url.href.startsWith('https://rupload.facebook.com/')) {
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    }

    if (url.pathname === '/v25.0/reel-1' && method === 'GET') {
      if (!finished) {
        return new Response(
          JSON.stringify({
            status: {
              video_status: 'upload_complete',
              uploading_phase: { status: 'complete' },
              processing_phase: { status: 'not_started' },
              publishing_phase: { status: 'not_started' },
            },
          }),
          { status: 200 }
        );
      }
      readsAfterFinish++;
      if (overrides.readAfterFinish) {
        return overrides.readAfterFinish(readsAfterFinish);
      }
      return new Response(
        JSON.stringify({
          status: {
            video_status: 'ready',
            uploading_phase: { status: 'complete' },
            processing_phase: { status: 'complete' },
            publishing_phase: {
              status: 'complete',
              publish_status: 'published',
            },
          },
        }),
        { status: 200 }
      );
    }

    if (url.pathname === '/v25.0/page-1/videos') {
      return new Response(
        JSON.stringify({ id: 'video-9', permalink_url: '/reel/video-9' }),
        { status: 200 }
      );
    }

    if (url.pathname.endsWith('/thumbnails') && method === 'POST') {
      return overrides.thumbnail
        ? overrides.thumbnail()
        : new Response(JSON.stringify({ success: true }), { status: 200 });
    }

    if (url.pathname.endsWith('/captions') && method === 'GET') {
      return overrides.captionsList
        ? overrides.captionsList()
        : new Response(JSON.stringify({ data: [] }), { status: 200 });
    }

    if (url.pathname.endsWith('/captions') && method === 'POST') {
      return overrides.captionsUpload
        ? overrides.captionsUpload(init.body)
        : new Response(JSON.stringify({ success: true }), { status: 200 });
    }

    if (url.pathname === '/v25.0/video-9' && method === 'GET') {
      if (overrides.videoStatus) {
        return overrides.videoStatus();
      }
      return new Response(
        JSON.stringify({ status: { video_status: 'ready' } }),
        { status: 200 }
      );
    }

    if (url.pathname === '/v27.0/video-9' && method === 'GET') {
      return new Response(JSON.stringify({ post_id: 'post-9' }), {
        status: 200,
      });
    }

    if (url.pathname === '/v27.0/page-1_post-9' && method === 'POST') {
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    }

    throw new Error(`Unexpected request ${method} ${url.href}`);
  }) as any;

  return calls;
};

const finishCall = (calls: Call[]) =>
  calls.find(
    (c) =>
      c.url.pathname === '/v25.0/page-1/video_reels' &&
      c.url.searchParams.get('upload_phase') !== 'start'
  );

const videosCall = (calls: Call[]) =>
  calls.find((c) => c.url.pathname === '/v25.0/page-1/videos');

describe('FacebookProvider video posts', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  const details = (settings: Partial<FacebookDto>, thumbnail?: string) => [
    {
      id: 'post-1',
      message: 'Episode description',
      settings: { post_type: 'post', ...settings } as FacebookDto,
      media: [
        {
          type: 'video' as const,
          path: VIDEO_URL,
          ...(thumbnail ? { thumbnail } : {}),
        },
      ],
    },
  ];

  const publish = (settings: Partial<FacebookDto>, thumbnail?: string) =>
    new FacebookProvider().post(
      'page-1',
      'token',
      details(settings, thumbnail),
      { internalId: 'page-1' } as any
    );

  it('reads the length of a stored video from the disk', async () => {
    const env = { ...process.env };
    const directory = mkdtempSync(join(tmpdir(), 'facebook-spec-'));
    writeFileSync(join(directory, 'episode.mp4'), mp4(60));
    process.env.UPLOAD_DIRECTORY = directory;
    process.env.FRONTEND_URL = 'https://cdn.test';
    process.env.STORAGE_PROVIDER = 'local';
    try {
      const calls = mockMeta(undefined);

      await publish({});

      expect(finishCall(calls)).toBeDefined();
      expect(videosCall(calls)).toBeUndefined();
      expect(calls.some((c) => c.url.href === VIDEO_URL)).toBe(false);
    } finally {
      process.env = env;
      rmSync(directory, { recursive: true, force: true });
    }
  });

  describe('a video of 90 seconds or less', () => {
    it('is published through the Reels API', async () => {
      const calls = mockMeta(mp4(75));

      const [result] = await publish({ title: 'Episode 1' });

      expect(videosCall(calls)).toBeUndefined();
      const upload = calls.find((c) =>
        c.url.href.startsWith('https://rupload.facebook.com/')
      )!;
      expect(upload.headers).toMatchObject({
        Authorization: 'OAuth token',
        file_url: VIDEO_URL,
      });
      const finish = JSON.parse(finishCall(calls)!.body);
      expect(finish).toEqual({
        upload_phase: 'finish',
        video_id: 'reel-1',
        video_state: 'PUBLISHED',
        description: 'Episode description',
        title: 'Episode 1',
      });
      expect(result).toEqual({
        id: 'post-1',
        postId: 'reel-1',
        releaseURL: 'https://www.facebook.com/reel/reel-1',
        status: 'success',
      });
    });

    it('carries the AI label in the finish call only when made_with_ai is on', async () => {
      const calls = mockMeta(mp4(75));

      await publish({ made_with_ai: true });

      expect(JSON.parse(finishCall(calls)!.body).is_ai_generated).toBe(true);
    });

    it('reads the length when moov comes after the media data', async () => {
      const calls = mockMeta(mp4(89.9, true));

      await publish({});

      expect(finishCall(calls)).toBeDefined();
      expect(videosCall(calls)).toBeUndefined();
    });

    it('treats exactly 90.0 seconds as a Reel', async () => {
      const calls = mockMeta(mp4(90));

      await publish({});

      expect(finishCall(calls)).toBeDefined();
    });

    it('goes to /videos when reels_mode is "videos"', async () => {
      const calls = mockMeta(mp4(75));

      await publish({ reels_mode: 'videos' });

      expect(videosCall(calls)).toBeDefined();
      expect(finishCall(calls)).toBeUndefined();
    });

    it('waits through the transient "does not exist" read after finish', async () => {
      const calls = mockMeta(mp4(75), {
        readAfterFinish: (attempt) =>
          attempt < 3
            ? graphError(
                100,
                33,
                "Unsupported get request. Object with ID 'reel-1' does not exist"
              )
            : new Response(
                JSON.stringify({
                  status: {
                    video_status: 'ready',
                    publishing_phase: { status: 'complete' },
                  },
                }),
                { status: 200 }
              ),
      });

      const [result] = await publish({});

      expect(result.status).toBe('success');
      expect(result.releaseURL).toBe('https://www.facebook.com/reel/reel-1');
      expect(
        calls.filter(
          (c) => c.url.pathname === '/v25.0/reel-1' && c.method === 'GET'
        ).length
      ).toBeGreaterThanOrEqual(4);
    });

    it('never asks for a second finish once publishing started', async () => {
      global.fetch = jest.fn(
        async () =>
          new Response(
            JSON.stringify({
              status: {
                video_status: 'processing',
                uploading_phase: { status: 'complete' },
                publishing_phase: { status: 'in_progress' },
              },
            }),
            { status: 200 }
          )
      ) as any;

      const check = await new FacebookProvider().checkPostStatus(
        'token',
        { postType: 'reel', videoId: 'reel-1', finished: false } as any,
        { internalId: 'page-1' } as any
      );

      expect(check).toEqual({
        status: 'pending',
        pendingData: { postType: 'reel', videoId: 'reel-1', finished: true },
      });
    });

    describe('once the finish call was sent', () => {
      const reel = (publishing: string) => () =>
        new Response(
          JSON.stringify({
            status: {
              video_status: 'upload_complete',
              uploading_phase: { status: 'complete' },
              publishing_phase: { status: publishing },
            },
          }),
          { status: 200 }
        );
      const finalize = () =>
        new FacebookProvider().finalizePost(
          'token',
          { postType: 'reel', videoId: 'reel-1' } as any,
          { internalId: 'page-1' } as any
        );

      it.each([
        [
          '502',
          () => new Response('<html>Bad gateway</html>', { status: 502 }),
        ],
        ['503', () => new Response('{"error":{"code":2}}', { status: 503 })],
        [
          'a request limit',
          () => graphError(4, undefined, '(#4) limit reached'),
        ],
      ])(
        'does not take a status read that fails with %s for a refusal',
        async (_name, answer) => {
          global.fetch = jest.fn(async () => answer()) as any;
          const pendingData = {
            postType: 'reel',
            videoId: 'reel-1',
            finished: true,
          } as any;

          expect(
            await new FacebookProvider().checkPostStatus('token', pendingData, {
              internalId: 'page-1',
            } as any)
          ).toEqual({ status: 'pending', pendingData });
        }
      );

      it.each(['in_progress', 'complete'])(
        'keeps waiting when it was answered with an error and publishing is %s',
        async (publishing) => {
          mockMeta(undefined, {
            finish: () => new Response('timeout', { status: 504 }),
            readAfterFinish: reel(publishing),
          });

          expect(await finalize()).toMatchObject({
            status: 'pending',
            pendingData: { finished: true },
          });
        }
      );

      it.each([4, 17, 32, 613])(
        'sends it again after the request limit %s',
        async (code) => {
          const calls = mockMeta(undefined, { finish: () => graphError(code) });

          const { pendingData } = (await finalize()) as any;

          expect(pendingData.finished).toBeUndefined();
          const next = new FacebookProvider();
          jest
            .spyOn(next as any, 'fetch')
            .mockImplementation(reel('not_started') as any);
          expect(
            (
              await next.checkPostStatus('token', pendingData, {
                internalId: 'page-1',
              } as any)
            ).status
          ).toBe('ready');
          expect(calls.filter((call) => call.method === 'GET')).toHaveLength(0);
        }
      );

      it('pauses before the old blocking post sends it again', async () => {
        const limited = [4, 4];
        const calls = mockMeta(mp4(60), {
          finish: () => {
            const code = limited.pop();
            return code
              ? graphError(code)
              : new Response(JSON.stringify({ success: true }), {
                  status: 200,
                });
          },
          readAfterFinish: (attempt) =>
            attempt > 2 ? reel('complete')() : reel('not_started')(),
        });
        mockTimer.mockClear();

        const [result] = await publish({});

        expect(result.status).toBe('success');
        const finishes = calls.filter(
          (call) =>
            call.url.pathname.endsWith('/video_reels') &&
            call.url.searchParams.get('upload_phase') !== 'start'
        );
        expect(finishes).toHaveLength(3);
        expect(mockTimer.mock.calls.length).toBeGreaterThanOrEqual(2);
      });

      it('keeps waiting when the status can not be reached', async () => {
        global.fetch = jest.fn(async () => {
          throw new TypeError('fetch failed');
        }) as any;
        const pendingData = {
          postType: 'reel',
          videoId: 'reel-1',
          finished: true,
        } as any;

        expect(
          await new FacebookProvider().checkPostStatus('token', pendingData, {
            internalId: 'page-1',
          } as any)
        ).toEqual({ status: 'pending', pendingData });
      });

      it('does not take one early read for a refusal after a lost answer', async () => {
        mockMeta(undefined, {
          finish: () => new Response('timeout', { status: 504 }),
          readAfterFinish: reel('not_started'),
        });

        expect(await finalize()).toMatchObject({
          status: 'pending',
          pendingData: { finished: true },
        });
      });

      it('keeps waiting when nothing tells whether Facebook took it', async () => {
        mockMeta(undefined, {
          finish: () => new Response('timeout', { status: 504 }),
          readAfterFinish: () => new Response('timeout', { status: 504 }),
        });

        expect(await finalize()).toMatchObject({
          status: 'pending',
          pendingData: { finished: true },
        });
      });

      it('fails the post when Facebook refused it', async () => {
        mockMeta(undefined, {
          finish: () => graphError(1363040, undefined, 'Wrong aspect ratio'),
          readAfterFinish: reel('not_started'),
        });

        await expect(finalize()).rejects.toMatchObject({ type: 'bad_body' });
      });
    });

    // also after a finish call whose connection broke, nothing notes that one
    it.each([
      ['fails', () => new Response('Bad gateway', { status: 502 }), true],
      ['is over the request limit', () => graphError(4), true],
      ['is refused', () => graphError(10, undefined, 'No permission'), false],
    ])(
      'asks again before the finish call unless the read %s',
      async (_name, answer, waits) => {
        global.fetch = jest.fn(async () => answer()) as any;
        const pendingData = { postType: 'reel', videoId: 'reel-1' } as any;
        const check = new FacebookProvider().checkPostStatus(
          'token',
          pendingData,
          { internalId: 'page-1' } as any
        );

        await (waits
          ? expect(check).resolves.toEqual({ status: 'pending', pendingData })
          : expect(check).rejects.toMatchObject({ type: 'bad_body' }));
      }
    );

    it.each(['1363040', '1363127', '1363128', '1363129'])(
      'says how to publish a video Facebook takes for no Reel (%s)',
      (code) => {
        expect(
          new FacebookProvider().handleErrors(
            JSON.stringify({ error: { code: 100, error_subcode: +code } })
          )
        ).toEqual({
          type: 'bad-body',
          value: expect.stringContaining('Page video'),
        });
      }
    );

    it('explains the 30 Reels per day limit', async () => {
      mockMeta(mp4(75), {
        start: () =>
          graphError(
            613,
            undefined,
            'Calls to this api have exceeded the rate limit.'
          ),
      });

      await expect(publish({})).rejects.toThrow(/30 Reels/);
    });

    it('fails the post when Facebook could not publish the Reel', async () => {
      mockMeta(mp4(75), {
        readAfterFinish: () =>
          new Response(
            JSON.stringify({
              status: {
                video_status: 'error',
                processing_phase: { status: 'error' },
                publishing_phase: { status: 'not_started' },
              },
            }),
            { status: 200 }
          ),
      });

      await expect(publish({})).rejects.toThrow(/could not publish the Reel/);
    });
  });

  describe('a video longer than 90 seconds', () => {
    it('keeps the /videos upload exactly as before', async () => {
      const calls = mockMeta(mp4(95));

      const [result] = await publish({ title: 'Episode 2' });

      expect(calls.some((c) => c.url.pathname.endsWith('/video_reels'))).toBe(
        false
      );
      const upload = videosCall(calls)!;
      expect(upload.url.searchParams.get('fields')).toBe('id,permalink_url');
      expect(JSON.parse(upload.body)).toEqual({
        file_url: VIDEO_URL,
        description: 'Episode description',
        title: 'Episode 2',
        published: true,
      });
      expect(result).toEqual({
        id: 'post-1',
        postId: 'video-9',
        releaseURL: 'https://www.facebook.com/reel/video-9',
        status: 'success',
      });
    });

    it('keeps the AI label edit of the /videos path', async () => {
      mockMeta(mp4(95));

      const [response] = await new FacebookProvider().postPending(
        'page-1',
        'token',
        details({ made_with_ai: true }),
        { internalId: 'page-1' } as any
      );

      expect(response.status).toBe('pending');
      expect(response.pendingData).toMatchObject({
        postType: 'video',
        videoId: 'video-9',
      });
    });
  });

  describe('a video shorter than 3 seconds', () => {
    it('goes to /videos', async () => {
      const calls = mockMeta(mp4(2.5));

      await publish({});

      expect(videosCall(calls)).toBeDefined();
      expect(finishCall(calls)).toBeUndefined();
    });
  });

  describe('a video whose length cannot be read', () => {
    it('goes to /videos when the file cannot be fetched', async () => {
      const calls = mockMeta(undefined);

      await publish({});

      expect(videosCall(calls)).toBeDefined();
      expect(finishCall(calls)).toBeUndefined();
    });

    it('goes to /videos when the file has no movie header', async () => {
      const calls = mockMeta(
        Buffer.concat([
          box('ftyp', Buffer.from('isom\0\0\0\0isom', 'latin1')),
          box('mdat', Buffer.alloc(512, 1)),
        ])
      );

      await publish({});

      expect(videosCall(calls)).toBeDefined();
      expect(finishCall(calls)).toBeUndefined();
    });
  });

  describe('cover', () => {
    const COVER = 'https://cdn.test/uploads/cover.jpg';
    const thumbnailCalls = (calls: Call[]) =>
      calls.filter(
        (c) => c.url.pathname.endsWith('/thumbnails') && c.method === 'POST'
      );

    beforeEach(() => {
      jest
        .spyOn(SocialAbstract.prototype as any, 'readOrFetch')
        .mockResolvedValue(Buffer.from('jpeg'));
    });

    it('sets the cover of a Reel once it is published', async () => {
      const calls = mockMeta(mp4(75));

      const [result] = await publish({}, COVER);

      const [cover] = thumbnailCalls(calls);
      expect(cover.url.pathname).toBe('/v25.0/reel-1/thumbnails');
      expect((cover.body as FormData).get('is_preferred')).toBe('true');
      expect((cover.body as FormData).get('source')).toBeInstanceOf(Blob);
      expect(calls.indexOf(cover)).toBeGreaterThan(
        calls.indexOf(finishCall(calls)!)
      );
      expect(result.status).toBe('success');
    });

    it('sets the cover of a Page video', async () => {
      const calls = mockMeta(mp4(95));

      const [result] = await publish({}, COVER);

      expect(thumbnailCalls(calls).map((c) => c.url.pathname)).toEqual([
        '/v25.0/video-9/thumbnails',
      ]);
      expect(result.status).toBe('success');
    });

    it('sets the cover of a Page video after its AI label', async () => {
      const calls = mockMeta(mp4(95));

      const [result] = await publish({ made_with_ai: true }, COVER);

      const label = calls.findIndex(
        (c) => c.url.pathname === '/v27.0/page-1_post-9'
      );
      const [cover] = thumbnailCalls(calls);
      expect(label).toBeGreaterThan(-1);
      expect(calls.indexOf(cover)).toBeGreaterThan(label);
      expect(result.status).toBe('success');
    });

    it('keeps the post successful when the cover is refused', async () => {
      const calls = mockMeta(mp4(75), {
        thumbnail: () => graphError(200, undefined, '(#200) Permissions error'),
      });

      const [result] = await publish({}, COVER);

      expect(thumbnailCalls(calls)).toHaveLength(1);
      expect(result).toMatchObject({
        status: 'success',
        releaseURL: 'https://www.facebook.com/reel/reel-1',
      });
    });

    it('does not send a cover without a thumbnail', async () => {
      const reel = mockMeta(mp4(75));
      await publish({});
      expect(thumbnailCalls(reel)).toHaveLength(0);

      const video = mockMeta(mp4(95));
      await publish({});
      expect(thumbnailCalls(video)).toHaveLength(0);
    });

    it('changes the cover of a video that is live', async () => {
      const calls = mockMeta(undefined);

      await new FacebookProvider().changeVideoCover('token', '77', COVER);

      expect(calls).toHaveLength(1);
      const [cover] = thumbnailCalls(calls);
      expect(cover.url.pathname).toBe('/v25.0/77/thumbnails');
      expect(cover.url.searchParams.get('access_token')).toBe('token');
      const form = cover.body as FormData;
      expect(form.get('is_preferred')).toBe('true');
      expect((form.get('source') as File).name).toBe('cover.jpg');
      expect(await (form.get('source') as File).text()).toBe('jpeg');
    });

    it('says why Facebook refused the new cover', async () => {
      mockMeta(undefined, {
        thumbnail: () => graphError(200, undefined, '(#200) Permissions error'),
      });

      await expect(
        new FacebookProvider().changeVideoCover('token', '77', COVER)
      ).rejects.toMatchObject({
        constructor: BadBody,
        details: [
          expect.objectContaining({
            json: expect.stringContaining('(#200) Permissions error'),
          }),
        ],
      });
    });

    it.each([
      ['fails', () => new Response('{}', { status: 500 })],
      [
        'does not answer',
        () => {
          throw new Error('socket hang up');
        },
      ],
    ])(
      'sends a new cover once when Facebook %s, and knows no outcome',
      async (_name, thumbnail) => {
        const calls = mockMeta(undefined, { thumbnail });

        await expect(
          new FacebookProvider().changeVideoCover('token', '77', COVER)
        ).rejects.toBeInstanceOf(UnknownOutcome);
        expect(thumbnailCalls(calls)).toHaveLength(1);
      }
    );

    it('sends no new cover that could not be read', async () => {
      jest
        .spyOn(SocialAbstract.prototype as any, 'readOrFetch')
        .mockRejectedValue(new Error('Request failed with status code 404'));
      const calls = mockMeta(undefined);

      await expect(
        new FacebookProvider().changeVideoCover('token', '77', COVER)
      ).rejects.toMatchObject({
        constructor: BadBody,
        message: 'The image could not be read, upload it again',
      });
      expect(calls).toHaveLength(0);
    });

    it('asks for the permission the cover needs and offers a reconnect', () => {
      const provider = new FacebookProvider();

      expect(provider.scopes).toContain('pages_read_user_content');
      expect(provider.features).toContainEqual(
        expect.objectContaining({
          scopes: ['pages_read_user_content'],
          pages: ['calendar'],
        })
      );
    });
  });

  describe('captions', () => {
    const SRT = '1\n00:00:00,000 --> 00:00:02,000\nMerhaba dünya\n';

    it.each([
      ['of 200 KB', { captions: SRT + 'a'.repeat(204_000) }, []],
      ['over 200 KB', { captions: SRT + 'ş'.repeat(103_000) }, ['captions']],
      [
        'of a story, that nobody sees',
        { post_type: 'story', captions: 'x', captions_language: '' },
        [],
      ],
    ])('checks captions %s', (_name, settings, refused) => {
      expect(
        validateSync(
          plainToInstance(FacebookDto, {
            post_type: 'post',
            captions_language: 'tr_TR',
            ...settings,
          })
        ).map((error) => error.property)
      ).toEqual(refused);
    });

    const uploads = (calls: Call[]) =>
      calls.filter(
        (c) =>
          c.url.pathname.endsWith('/captions') &&
          c.method === 'POST' &&
          (c.body as FormData).has('captions_file')
      );

    it('uploads the SRT to a Reel once it is published', async () => {
      const calls = mockMeta(mp4(75));

      const [result] = await publish({
        captions: SRT,
        captions_language: 'tr_TR',
      });

      const [upload] = uploads(calls);
      expect(upload.url.pathname).toBe('/v25.0/reel-1/captions');
      const file = (upload.body as FormData).get('captions_file') as File;
      expect(file.name).toBe('captions.tr_TR.srt');
      expect(await file.text()).toBe(SRT);
      expect((upload.body as FormData).get('default_locale')).toBe('tr_TR');
      expect(calls.indexOf(upload)).toBeGreaterThan(
        calls.indexOf(finishCall(calls)!)
      );
      expect(result.status).toBe('success');
    });

    it('sends the SRT as one of the file types Facebook takes', async () => {
      const calls = mockMeta(undefined);

      await new FacebookProvider().uploadCaptions(
        'token',
        'video-3',
        { srt: SRT, language: 'tr_TR' },
        { internalId: 'page-1' } as any
      );

      const file = (uploads(calls)[0].body as FormData).get(
        'captions_file'
      ) as File;
      expect(file.type).toBe('text/plain');
      expect(file.name).toBe('captions.tr_TR.srt');
    });

    it('uploads the SRT to a Page video', async () => {
      const calls = mockMeta(mp4(95));

      const [result] = await publish({
        captions: SRT,
        captions_language: 'tr_TR',
      });

      expect(uploads(calls).map((c) => c.url.pathname)).toEqual([
        '/v25.0/video-9/captions',
      ]);
      expect(result.status).toBe('success');
    });

    it('uploads the SRT to a Page video after its AI label', async () => {
      const calls = mockMeta(mp4(95));

      const [result] = await publish({
        made_with_ai: true,
        captions: SRT,
        captions_language: 'tr_TR',
      });

      const label = calls.findIndex(
        (c) => c.url.pathname === '/v27.0/page-1_post-9'
      );
      expect(label).toBeGreaterThan(-1);
      expect(calls.indexOf(uploads(calls)[0])).toBeGreaterThan(label);
      expect(result.status).toBe('success');
    });

    it('keeps the post successful when the captions are refused', async () => {
      const calls = mockMeta(mp4(75), {
        captionsUpload: () => graphError(482, undefined, 'locale applied'),
      });

      const [result] = await publish({
        captions: SRT,
        captions_language: 'tr_TR',
      });

      expect(uploads(calls)).toHaveLength(1);
      expect(result).toMatchObject({
        status: 'success',
        releaseURL: 'https://www.facebook.com/reel/reel-1',
      });
      expect(console.warn).toHaveBeenCalledWith(
        'Facebook did not add the captions to the video',
        expect.objectContaining({ videoId: 'reel-1' })
      );
      expect(result.note).toBe(
        'Your post is live, but Facebook did not take the captions. Please add what is missing on Facebook.'
      );
    });

    it('names the cover and the captions Facebook refused in one note', async () => {
      mockMeta(mp4(95), {
        captionsUpload: () => graphError(482, undefined, 'locale applied'),
        thumbnail: () => graphError(10),
      });

      const [result] = await publish(
        { captions: SRT, captions_language: 'tr_TR' },
        'https://cdn.test/uploads/cover.jpg'
      );

      expect(result).toMatchObject({
        status: 'success',
        note: 'Your post is live, but Facebook did not take the cover and the captions. Please add what is missing on Facebook.',
      });
    });

    it('leaves no note when Facebook took the captions', async () => {
      mockMeta(mp4(75));

      const [result] = await publish({
        captions: SRT,
        captions_language: 'tr_TR',
      });

      expect(result.note).toBeUndefined();
    });

    it('removes the automatic captions of the language before the upload', async () => {
      const calls = mockMeta(mp4(75), {
        captionsList: () =>
          new Response(
            JSON.stringify({
              data: [{ locale: 'tr_TR', is_auto_generated: true }],
            }),
            { status: 200 }
          ),
      });

      await publish({ captions: SRT, captions_language: 'tr_TR' });

      const posts = calls.filter(
        (c) => c.url.pathname.endsWith('/captions') && c.method === 'POST'
      );
      expect(posts).toHaveLength(2);
      expect((posts[0].body as FormData).get('locales_to_delete')).toBe(
        '["tr_TR"]'
      );
      expect((posts[0].body as FormData).has('captions_file')).toBe(false);
      expect((posts[1].body as FormData).has('captions_file')).toBe(true);
    });

    it('replaces the automatic captions Facebook did not list when it refuses the language', async () => {
      let attempts = 0;
      const calls = mockMeta(mp4(75), {
        captionsUpload: (body) => {
          if (!body.has('captions_file')) {
            return new Response(JSON.stringify({ success: true }), {
              status: 200,
            });
          }
          attempts++;
          return attempts === 1
            ? graphError(482, undefined, 'locale applied')
            : new Response(JSON.stringify({ success: true }), { status: 200 });
        },
      });

      const [result] = await publish({
        captions: SRT,
        captions_language: 'tr_TR',
      });

      const posts = calls.filter(
        (c) => c.url.pathname.endsWith('/captions') && c.method === 'POST'
      );
      expect(
        posts.map((c) => (c.body as FormData).has('captions_file'))
      ).toEqual([true, false, true]);
      expect((posts[1].body as FormData).get('locales_to_delete')).toBe(
        '["tr_TR"]'
      );
      expect(result.status).toBe('success');
      expect(console.warn).not.toHaveBeenCalledWith(
        'Facebook did not add the captions to the video',
        expect.anything()
      );
    });

    it('removes the language only once', async () => {
      const calls = mockMeta(mp4(75), {
        captionsList: () =>
          new Response(
            JSON.stringify({
              data: [{ locale: 'tr_TR', is_auto_generated: true }],
            }),
            { status: 200 }
          ),
        captionsUpload: (body) =>
          body.has('captions_file')
            ? graphError(482, undefined, 'locale applied')
            : new Response(JSON.stringify({ success: true }), { status: 200 }),
      });

      const [result] = await publish({
        captions: SRT,
        captions_language: 'tr_TR',
      });

      const removals = calls.filter(
        (c) =>
          c.url.pathname.endsWith('/captions') &&
          c.method === 'POST' &&
          (c.body as FormData).has('locales_to_delete')
      );
      expect(removals).toHaveLength(1);
      expect(uploads(calls)).toHaveLength(1);
      expect(result.status).toBe('success');
      expect(console.warn).toHaveBeenCalledWith(
        'Facebook did not add the captions to the video',
        expect.objectContaining({ videoId: 'reel-1' })
      );
    });

    it('leaves the language alone when the caption list could not be read', async () => {
      const calls = mockMeta(mp4(75), {
        captionsList: () => graphError(100, undefined, 'Invalid parameter'),
        captionsUpload: (body) =>
          body.has('captions_file')
            ? graphError(482, undefined, 'locale applied')
            : new Response(JSON.stringify({ success: true }), { status: 200 }),
      });

      await publish({ captions: SRT, captions_language: 'tr_TR' });

      expect(
        calls.filter(
          (c) =>
            c.url.pathname.endsWith('/captions') &&
            c.method === 'POST' &&
            (c.body as FormData).has('locales_to_delete')
        )
      ).toHaveLength(0);
      expect(console.warn).toHaveBeenCalledWith(
        'Facebook did not add the captions to the video',
        expect.objectContaining({ videoId: 'reel-1' })
      );
    });

    it('waits for a Page video to be processed before its captions', async () => {
      const pending = mockMeta(mp4(95));

      const [response] = await new FacebookProvider().postPending(
        'page-1',
        'token',
        details({ captions: SRT, captions_language: 'tr_TR' }),
        { internalId: 'page-1' } as any
      );

      expect(response.status).toBe('pending');
      expect(response.pendingData).toMatchObject({
        postType: 'video',
        videoId: 'video-9',
        madeWithAi: false,
      });
      expect(
        pending.filter((c) => c.url.pathname.endsWith('/captions'))
      ).toHaveLength(0);

      const calls = mockMeta(mp4(95));
      const [result] = await publish({
        captions: SRT,
        captions_language: 'tr_TR',
      });

      const ready = calls.findIndex(
        (c) => c.url.pathname === '/v25.0/video-9' && c.method === 'GET'
      );
      expect(ready).toBeGreaterThan(-1);
      expect(calls.indexOf(uploads(calls)[0])).toBeGreaterThan(ready);
      expect(calls.some((c) => c.url.pathname === '/v27.0/page-1_post-9')).toBe(
        false
      );
      expect(result).toMatchObject({
        status: 'success',
        postId: 'video-9',
      });
    });

    it('keeps the AI label of a Page video that was already waiting', async () => {
      const calls = mockMeta(undefined);

      await new FacebookProvider().finalizePost(
        'token',
        { postType: 'video', videoId: 'video-9' } as any,
        { internalId: 'page-1' } as any
      );

      expect(calls.some((c) => c.url.pathname === '/v27.0/page-1_post-9')).toBe(
        true
      );
    });

    describe('of a Page video that takes long to process', () => {
      const check = (minutes: number) => {
        mockMeta(undefined, {
          videoStatus: () =>
            new Response(
              JSON.stringify({ status: { video_status: 'processing' } }),
              { status: 200 }
            ),
        });
        return new FacebookProvider().checkPostStatus(
          'token',
          {
            postType: 'video',
            videoId: 'video-9',
            started: Date.now() - minutes * 60 * 1000,
            madeWithAi: false,
            captions: SRT,
            captionsLanguage: 'tr_TR',
          } as any,
          { internalId: 'page-1' } as any
        );
      };

      it('are waited for as long as the workflow asks', async () => {
        expect((await check(24)).status).toBe('pending');
      });

      it('are not waited for longer than the old blocking post can', async () => {
        let now = Date.now();
        const started = now;
        jest.spyOn(Date, 'now').mockImplementation(() => now);
        const calls = mockMeta(undefined, {
          videoStatus: () => {
            now += 60 * 1000;
            return new Response(
              JSON.stringify({ status: { video_status: 'processing' } }),
              { status: 200 }
            );
          },
        });

        const [result] = await publish({
          reels_mode: 'videos',
          captions: SRT,
          captions_language: 'tr_TR',
        });

        expect(result.status).toBe('success');
        expect(uploads(calls)).toHaveLength(1);
        expect(now - started).toBeLessThan(7 * 60 * 1000);
      });

      it('are tried once before the post completes without them', async () => {
        expect((await check(26)).status).toBe('ready');
      });
    });

    it('fails a Page video Facebook could not process', async () => {
      mockMeta(undefined, {
        videoStatus: () =>
          new Response(JSON.stringify({ status: { video_status: 'error' } }), {
            status: 200,
          }),
      });

      await expect(
        new FacebookProvider().checkPostStatus(
          'token',
          {
            postType: 'video',
            videoId: 'video-9',
            started: Date.now(),
            madeWithAi: false,
            captions: SRT,
            captionsLanguage: 'tr_TR',
          } as any,
          { internalId: 'page-1' } as any
        )
      ).rejects.toMatchObject({ type: 'bad_body' });
    });

    it('reports the captions of a Page video that was not processed in time', async () => {
      const calls = mockMeta(undefined, {
        captionsUpload: () => graphError(100, undefined, 'not processed yet'),
      });

      const check = await new FacebookProvider().finalizePost(
        'token',
        {
          postType: 'video',
          videoId: 'video-9',
          madeWithAi: false,
          thumbnail: 'https://cdn.test/uploads/cover.jpg',
          captions: SRT,
          captionsLanguage: 'tr_TR',
        } as any,
        { internalId: 'page-1' } as any
      );

      expect(check).toMatchObject({
        status: 'completed',
        note: expect.stringContaining('the captions'),
      });
      expect(uploads(calls)).toHaveLength(1);
      expect(console.warn).toHaveBeenCalledWith(
        'Facebook did not add the captions to the video',
        expect.objectContaining({ videoId: 'video-9' })
      );
      expect(console.warn).not.toHaveBeenCalledWith(
        'Facebook did not add the AI generated label to the post',
        expect.anything()
      );
    });

    it('does not upload a second file for a language that has one', async () => {
      const calls = mockMeta(undefined, {
        captionsList: () =>
          new Response(
            JSON.stringify({
              data: [{ locale: 'tr_TR', is_auto_generated: false }],
            }),
            { status: 200 }
          ),
      });

      const result = await new FacebookProvider().uploadCaptions(
        'token',
        'video-3',
        { srt: SRT, language: 'tr_TR' },
        { internalId: 'page-1' } as any
      );

      expect(result).toBe('exists');
      expect(uploads(calls)).toHaveLength(0);
    });

    it('uploads to a video published outside of Postiz', async () => {
      const calls = mockMeta(undefined);

      const result = await new FacebookProvider().uploadCaptions(
        'token',
        'video-3',
        { srt: SRT, language: 'tr_TR' },
        { internalId: 'page-1' } as any
      );

      expect(result).toBe('uploaded');
      expect(uploads(calls)[0].url.pathname).toBe('/v25.0/video-3/captions');
    });

    it('refuses a file over the 200 KB Facebook takes', async () => {
      const calls = mockMeta(undefined);

      await expect(
        new FacebookProvider().uploadCaptions(
          'token',
          'video-3',
          { srt: SRT + 'ş'.repeat(103 * 1024), language: 'tr_TR' },
          { internalId: 'page-1' } as any
        )
      ).rejects.toThrow('200 KB');
      expect(uploads(calls)).toHaveLength(0);
    });

    it('does not touch captions without an SRT', async () => {
      const reel = mockMeta(mp4(75));
      await publish({ captions_language: 'tr_TR' });
      expect(
        reel.filter((c) => c.url.pathname.endsWith('/captions'))
      ).toHaveLength(0);

      const video = mockMeta(mp4(95));
      await publish({});
      expect(
        video.filter((c) => c.url.pathname.endsWith('/captions'))
      ).toHaveLength(0);
    });

    it('asks for a Facebook locale with the captions', () => {
      const errors = validateSync(
        plainToInstance(FacebookDto, {
          post_type: 'post',
          captions: SRT,
          captions_language: 'tr',
        })
      );

      expect(errors.map((e) => e.property)).toContain('captions_language');
    });
  });
});

describe('FacebookProvider stories', () => {
  const originalFetch = global.fetch;
  const PHOTO_URL = 'https://cdn.test/uploads/cover.jpg';

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  const mockStories = (
    videoStatuses: string[] = ['upload_complete'],
    finish: () => Response = () =>
      new Response(JSON.stringify({ success: true, post_id: 'story-1' }), {
        status: 200,
      })
  ) => {
    const calls: Call[] = [];
    let statusReads = 0;
    let published = 0;

    global.fetch = jest.fn(async (input: any, init: any = {}) => {
      const url = new URL(String(input));
      const method = init.method || 'GET';
      calls.push({ url, method, headers: init.headers || {}, body: init.body });

      if (
        url.pathname === '/v25.0/page-1/video_stories' &&
        url.searchParams.get('upload_phase') === 'start'
      ) {
        return new Response(
          JSON.stringify({
            video_id: 'story-video-1',
            upload_url:
              'https://rupload.facebook.com/video-upload/v25.0/story-video-1',
          }),
          { status: 200 }
        );
      }

      if (url.href.startsWith('https://rupload.facebook.com/')) {
        return new Response(JSON.stringify({ success: true }), {
          status: 200,
        });
      }

      if (url.pathname === '/v25.0/story-video-1' && method === 'GET') {
        const status =
          videoStatuses[Math.min(statusReads++, videoStatuses.length - 1)];
        return new Response(
          JSON.stringify({ status: { video_status: status } }),
          { status: 200 }
        );
      }

      if (url.pathname === '/v25.0/page-1/photos') {
        return new Response(JSON.stringify({ id: 'story-photo-1' }), {
          status: 200,
        });
      }

      if (
        url.pathname === '/v25.0/page-1/video_stories' &&
        url.searchParams.get('upload_phase') === 'finish'
      ) {
        published++;
        return finish();
      }

      if (url.pathname === '/v25.0/page-1/photo_stories') {
        published++;
        return new Response(
          JSON.stringify({ success: true, post_id: `story-${published}` }),
          { status: 200 }
        );
      }

      throw new Error(`Unexpected request ${method} ${url.href}`);
    }) as any;

    return calls;
  };

  const story = (paths: string[], settings: Partial<FacebookDto> = {}) =>
    new FacebookProvider().post(
      'page-1',
      'token',
      [
        {
          id: 'post-1',
          message: '',
          settings: { post_type: 'story', ...settings } as FacebookDto,
          media: paths.map((path) => ({
            type: path.endsWith('.mp4')
              ? ('video' as const)
              : ('image' as const),
            path,
          })),
        },
      ],
      { internalId: 'page-1' } as any
    );

  const published = (calls: Call[]) =>
    calls.filter(
      (c) =>
        c.url.pathname === '/v25.0/page-1/photo_stories' ||
        (c.url.pathname === '/v25.0/page-1/video_stories' &&
          c.url.searchParams.get('upload_phase') === 'finish')
    );

  it('publishes a video story in the start, upload and finish phases', async () => {
    const calls = mockStories();

    const [result] = await story([VIDEO_URL]);

    const upload = calls.find((c) =>
      c.url.href.startsWith('https://rupload.facebook.com/')
    );
    expect(upload?.method).toBe('POST');
    expect(upload?.headers.file_url).toBe(VIDEO_URL);
    expect(upload?.headers.Authorization).toBe('OAuth token');

    const [finish] = published(calls);
    expect(finish.method).toBe('POST');
    expect(finish.url.searchParams.get('video_id')).toBe('story-video-1');
    expect(finish.url.searchParams.has('is_ai_generated')).toBe(false);

    expect(result).toEqual({
      id: 'post-1',
      postId: 'story-1',
      releaseURL: 'https://www.facebook.com/stories/story-1',
      status: 'success',
    });
  });

  it('waits until Facebook has the whole video before the finish phase', async () => {
    const calls = mockStories([
      'in_progress',
      'in_progress',
      'upload_complete',
    ]);

    await story([VIDEO_URL]);

    const finishAt = calls.indexOf(published(calls)[0]);
    const statusReads = calls
      .slice(0, finishAt)
      .filter((c) => c.url.pathname === '/v25.0/story-video-1');
    expect(statusReads.length).toBeGreaterThanOrEqual(3);
    expect(published(calls)).toHaveLength(1);
  });

  it('fails the post when Facebook could not process the video', async () => {
    const calls = mockStories(['error']);

    await expect(story([VIDEO_URL])).rejects.toThrow();

    expect(published(calls)).toHaveLength(0);
  });

  it('labels the story as AI generated only when made_with_ai is on', async () => {
    const calls = mockStories();

    await story([VIDEO_URL], { made_with_ai: true });

    expect(published(calls)[0].url.searchParams.get('is_ai_generated')).toBe(
      'true'
    );
  });

  it('publishes every media as its own story, in order and once', async () => {
    const calls = mockStories(
      ['upload_complete'],
      () =>
        new Response(JSON.stringify({ success: true, post_id: 'story-2' }), {
          status: 200,
        })
    );

    const [result] = await story([PHOTO_URL, VIDEO_URL]);

    const photo = calls.find((c) => c.url.pathname === '/v25.0/page-1/photos');
    expect(JSON.parse(photo?.body)).toEqual({
      url: PHOTO_URL,
      published: false,
    });
    expect(
      published(calls).map((c) => c.url.pathname.split('/').pop())
    ).toEqual(['photo_stories', 'video_stories']);
    expect(published(calls)[0].url.searchParams.get('photo_id')).toBe(
      'story-photo-1'
    );
    expect(result.releaseURL).toBe('https://www.facebook.com/stories/story-2');
  });
});

describe('FacebookProvider video analytics', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  const insight = (name: string, value: any) => ({
    name,
    period: 'lifetime',
    values: [{ value }],
  });

  const mockInsights = (
    asked: any[],
    defaults: () => Response = () =>
      new Response(
        JSON.stringify({
          data: [
            insight('blue_reels_play_count', 100),
            insight('fb_reels_replay_count', 24),
            insight('fb_reels_total_plays', 999),
            insight('post_video_avg_time_watched', 4600),
            insight('post_video_view_time', 552000),
            insight('post_video_retention_graph', { 0: 1, 1: 0.8, 2: 0.5 }),
          ],
        }),
        { status: 200 }
      )
  ) => {
    const calls: URL[] = [];
    global.fetch = jest.fn(async (input: any) => {
      const url = new URL(String(input));
      calls.push(url);
      if (url.pathname === '/v25.0/reel-1/video_insights') {
        return url.searchParams.has('metric')
          ? new Response(JSON.stringify({ data: asked }), { status: 200 })
          : defaults();
      }
      throw new Error(`Unexpected request ${url.href}`);
    }) as any;
    return calls;
  };

  const reelInsights = [
    insight('fb_reels_total_plays', 124),
    insight('post_video_likes_by_reaction_type', { like: 3, love: 1 }),
    insight('post_video_social_actions', { COMMENT: 2, SHARE: 5 }),
  ];

  const load = () =>
    new FacebookProvider().postAnalytics('page-1', 'token', 'reel-1', 7);

  const totals = (metrics: any[]) =>
    Object.fromEntries(
      metrics
        .filter((metric) => !metric.curve)
        .map((metric) => [metric.key, metric.data[0].total])
    );

  it('reads the plays, watch time, comments and shares of a Reel', async () => {
    mockInsights(reelInsights);

    expect(totals(await load())).toEqual({
      plays: '124',
      reactions: '4',
      engagement: '7',
      comments: '2',
      shares: '5',
      initial_plays: '100',
      replays: '24',
      average_watch_time_seconds: '4.6',
      watch_time_minutes: '9.2',
    });
  });

  it('draws the retention of a Reel along the video', async () => {
    mockInsights(reelInsights);

    const retention = (await load()).find(
      (metric) => metric.key === 'audience_retention'
    );

    expect(retention?.ratio).toBe(true);
    expect(retention?.data).toEqual([]);
    expect(retention?.curve).toEqual([
      { position: 0, value: 1 },
      { position: 0.5, value: 0.8 },
      { position: 1, value: 0.5 },
    ]);
  });

  it('reads the watch time and retention of a Page video', async () => {
    mockInsights(
      [insight('total_video_views', 80)],
      () =>
        new Response(
          JSON.stringify({
            data: [
              insight('total_video_views', 80),
              insight('total_video_avg_time_watched', 30000),
              insight('total_video_view_total_time', 2400000),
              insight('total_video_retention_graph', { 0: 100, 1: 60 }),
            ],
          }),
          { status: 200 }
        )
    );

    const metrics = await load();

    expect(totals(metrics)).toEqual({
      views: '80',
      average_watch_time_seconds: '30',
      watch_time_minutes: '40',
    });
    expect(
      metrics.find((metric) => metric.key === 'audience_retention')?.curve
    ).toEqual([
      { position: 0, value: 1 },
      { position: 1, value: 0.6 },
    ]);
  });

  it('keeps the plays and reactions when the other metrics cannot be read', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    mockInsights(
      reelInsights,
      () =>
        new Response(
          JSON.stringify({ error: { message: 'Unsupported', code: 100 } }),
          { status: 400 }
        )
    );

    expect(Object.keys(totals(await load()))).toEqual([
      'plays',
      'reactions',
      'engagement',
      'comments',
      'shares',
    ]);
  });

  it('never asks for the Reel reach Meta took away', async () => {
    const calls = mockInsights(reelInsights);

    await load();

    expect(
      calls.some((url) =>
        (url.searchParams.get('metric') || '').includes('impressions')
      )
    ).toBe(false);
  });
});

describe('FacebookProvider post analytics keys', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('names every metric of a feed post for machines', async () => {
    global.fetch = jest.fn(
      async () =>
        new Response(
          JSON.stringify({
            data: [
              { name: 'post_total_media_view_unique', values: [{ value: 50 }] },
              { name: 'post_clicks', values: [{ value: 7 }] },
              {
                name: 'post_clicks_by_type',
                values: [{ value: { 'link clicks': 3 } }],
              },
              {
                name: 'post_reactions_by_type_total',
                values: [{ value: { like: 2 } }],
              },
            ],
          }),
          { status: 200 }
        )
    ) as any;

    const metrics = await new FacebookProvider().postAnalytics(
      'page-1',
      'token',
      'page-1_post-1',
      7
    );

    expect(metrics.map((metric) => metric.key)).toEqual([
      'reach',
      'clicks',
      'clicks_by_type',
      'reactions',
    ]);
  });
});

describe('Meta checkChannel', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('reads the Page and takes only a refused token as an answer', async () => {
    const answer = jest.fn(
      async (_url: any) => new Response('{"id":"page-1"}', { status: 200 })
    );
    global.fetch = answer as any;
    const check = () =>
      new FacebookProvider().checkChannel('token', {
        internalId: 'page-1',
      } as any);

    await check();
    expect(String(answer.mock.calls[0][0])).toContain('/page-1?fields=id');

    answer.mockResolvedValue(
      new Response(
        JSON.stringify({
          error: { code: 190, message: 'Error validating access token' },
        }),
        { status: 400 }
      )
    );
    await expect(check()).rejects.toMatchObject({ type: 'refresh_token' });
  });
});

describe('FacebookProvider.channelVideos', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  const video = (id: string, overrides: Record<string, any> = {}) => ({
    id: `page-1_${id}`,
    created_time: new Date().toISOString().replace(/\.\d+Z$/, '+0000'),
    message: `Text ${id}`,
    permalink_url: `https://www.facebook.com/reel/${id}`,
    full_picture: `https://scontent/${id}.jpg`,
    attachments: { data: [{ media_type: 'video', target: { id } }] },
    ...overrides,
  });

  const mock = (posts: object[], insights: (id: string) => Response) => {
    const calls: URL[] = [];
    global.fetch = jest.fn(async (input: any) => {
      const url = new URL(String(input));
      calls.push(url);
      return url.pathname.endsWith('/published_posts')
        ? new Response(JSON.stringify({ data: posts }), { status: 200 })
        : insights(url.pathname.split('/')[2]);
    }) as any;
    return calls;
  };

  const metrics = (values: Record<string, any>) =>
    new Response(
      JSON.stringify({
        data: Object.entries(values).map(([name, value]) => ({
          name,
          values: [{ value }],
        })),
      }),
      { status: 200 }
    );

  it('lists the videos of the Page with the metrics of each one', async () => {
    const calls = mock(
      [
        video('v1'),
        video('p1', { attachments: { data: [{ media_type: 'photo' }] } }),
        video('t1', { attachments: undefined }),
      ],
      () =>
        metrics({
          fb_reels_total_plays: 900,
          post_video_likes_by_reaction_type: { like: 10, love: 5 },
          post_video_social_actions: { COMMENT: 3, SHARE: 0 },
        })
    );

    expect(
      await new FacebookProvider().channelVideos('page-1', 'token', 30)
    ).toEqual([
      {
        id: 'v1',
        title: 'Text v1',
        create_time: expect.stringMatching(/Z$/),
        duration: null,
        share_url: 'https://www.facebook.com/reel/v1',
        cover_image_url: 'https://scontent/v1.jpg',
        view_count: 900,
        like_count: 15,
        comment_count: 3,
        share_count: 0,
      },
    ]);
    expect(calls[0].pathname).toBe('/v25.0/page-1/published_posts');
    expect(Number(calls[0].searchParams.get('since'))).toBeCloseTo(
      Date.now() / 1000 - 30 * 24 * 60 * 60,
      -2
    );
  });

  it('keeps the list when the metrics of one video fail', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    mock([video('v1'), video('v2')], (id) => {
      if (id === 'v1') {
        throw new TypeError('fetch failed');
      }
      return metrics({ total_video_views: 7 });
    });

    const videos = await new FacebookProvider().channelVideos(
      'page-1',
      'token',
      30
    );

    expect(videos.map((p) => [p.id, p.view_count, p.like_count])).toEqual([
      ['v1', null, null],
      ['v2', 7, null],
    ]);
  });
});

describe('FacebookProvider comments', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
  });

  const mock = (data: object, status = 200) => {
    const calls: { url: URL; init: any }[] = [];
    global.fetch = jest.fn(async (input: any, init: any = {}) => {
      calls.push({ url: new URL(String(input)), init });
      return new Response(JSON.stringify(data), { status });
    }) as any;
    return calls;
  };

  it('lists the comments of the newest posts with their replies', async () => {
    const calls = mock({
      data: [
        {
          id: 'page-1_1',
          message: 'Episode 4',
          permalink_url: 'https://www.facebook.com/reel/1',
          comments: {
            data: [
              {
                id: '1_10',
                message: 'Great!',
                from: { id: 'user-1', name: 'Ada' },
                created_time: '2026-12-20T10:00:00+0000',
                permalink_url: 'https://www.facebook.com/1?comment_id=10',
                can_comment: true,
                comments: {
                  data: [
                    {
                      id: '1_12',
                      message: 'You are welcome',
                      from: { id: 'page-1', name: 'Page' },
                      created_time: '2026-12-20T12:00:00+0000',
                    },
                    {
                      id: '1_11',
                      message: 'Thanks',
                      created_time: '2026-12-20T11:00:00+0000',
                      is_hidden: false,
                    },
                    {
                      id: '1_14',
                      message: 'Buy followers',
                      from: { id: 'user-2', name: 'Spam' },
                      created_time: '2026-12-20T13:00:00+0000',
                      is_hidden: true,
                    },
                  ],
                },
              },
            ],
          },
        },
        { id: 'page-1_2', message: 'No comments' },
      ],
    });

    expect(
      await new FacebookProvider().channelComments('page-1', 'token')
    ).toEqual([
      {
        id: '1_10',
        text: 'Great!',
        author: 'Ada',
        createdAt: '2026-12-20T10:00:00.000Z',
        own: false,
        url: 'https://www.facebook.com/1?comment_id=10',
        canReply: true,
        post: {
          title: 'Episode 4',
          url: 'https://www.facebook.com/reel/1',
        },
        replies: [
          // Facebook does not always say who wrote it
          expect.objectContaining({ id: '1_11', author: '', own: false }),
          expect.objectContaining({ id: '1_12', author: 'Page', own: true }),
          {
            id: '1_14',
            text: 'Buy followers',
            author: 'Spam',
            createdAt: '2026-12-20T13:00:00.000Z',
            own: false,
            hidden: true,
          },
        ],
      },
    ]);
    expect(calls[0].url.pathname).toMatch(/\/page-1\/published_posts$/);
    const fields = calls[0].url.searchParams.get('fields')!;
    expect(fields).toContain('comments.order(reverse_chronological)');
    // asked for the comments and for their replies
    expect(fields.match(/\bis_hidden\b/g)).toHaveLength(2);
  });

  it('answers a comment with the token it was given', async () => {
    const calls = mock({ id: '1_13' });
    expect(
      await new FacebookProvider().replyToComment('new-token', '1_10', 'Hi')
    ).toEqual({ id: '1_13' });
    expect(calls[0].url.pathname).toMatch(/\/1_10\/comments$/);
    expect(calls[0].url.searchParams.get('access_token')).toBe('new-token');
    expect(JSON.parse(calls[0].init.body)).toEqual({ message: 'Hi' });
  });

  it.each([true, false])('hides a comment: %s', async (hidden) => {
    const calls = mock({ success: true });

    await new FacebookProvider().hideComment('new-token', '1_10', hidden);

    expect(calls).toHaveLength(1);
    expect(calls[0].init.method).toBe('POST');
    expect(calls[0].url.pathname).toMatch(/\/1_10$/);
    expect(calls[0].url.searchParams.get('access_token')).toBe('new-token');
    expect(JSON.parse(calls[0].init.body)).toEqual({ is_hidden: hidden });
  });

  it('asks for no permission more than answering a comment needs', () => {
    const { scopes, features } = new FacebookProvider();
    expect(scopes).toContain('pages_manage_engagement');
    expect(features.find((p) => p.key === 'comments')!.scopes).toEqual([
      'pages_read_user_content',
      'pages_manage_engagement',
    ]);
  });

  it('sends a reply once, also when the answer is an error', async () => {
    const reply = () =>
      new FacebookProvider().replyToComment('token', '1_10', 'Hi');

    let calls = mock({ error: { message: 'backend' } }, 500);
    await expect(reply()).rejects.toBeInstanceOf(UnknownOutcome);
    expect(calls).toHaveLength(1);

    calls = mock({ error: { error_subcode: 1390008 } }, 400);
    await expect(reply()).rejects.toMatchObject({
      constructor: BadBody,
      message: 'You are posting too fast, please slow down',
    });

    // the answer breaks off
    global.fetch = jest.fn(async () => new Response('{"id":')) as any;
    await expect(reply()).rejects.toBeInstanceOf(UnknownOutcome);

    calls = mock({ error: { message: '(#200) Permissions error' } }, 403);
    await expect(reply()).rejects.toBeInstanceOf(BadBody);
    expect(calls).toHaveLength(1);
  });
});
