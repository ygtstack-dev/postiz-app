import { RefreshToken } from '@gitroom/nestjs-libraries/integrations/social.abstract';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { OAuth2Client } from 'google-auth-library';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import {
  BadBody,
  RefreshToken,
  UnknownOutcome,
  refusalMessage,
} from '@gitroom/nestjs-libraries/integrations/social.abstract';
import { YoutubeProvider } from '@gitroom/nestjs-libraries/integrations/social/youtube.provider';
import { YoutubeSettingsDto } from '@gitroom/nestjs-libraries/dtos/posts/providers-settings/youtube.settings.dto';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';

jest.mock('@gitroom/helpers/utils/timer', () => ({
  timer: () => Promise.resolve(),
}));

type Call = { url: string; method: string; headers: any; body: any };

const UPLOAD_URL = 'https://upload.youtube.test/session/1';

const mockGoogle = (
  overrides: {
    probe?: () => Response;
    uploaded?: () => string;
    playlistItems?: (url: string) => Response;
    playlistInsert?: (body: any) => Response;
    captionsList?: () => Response;
    captionsInsert?: () => Response;
    videos?: (url: string) => Response;
    videoUpdate?: (body: any) => Response;
    comments?: () => Response;
    commentInsert?: (body: any) => Response;
    media?: { url: string; size: number };
  } = {}
) => {
  const calls: Call[] = [];
  global.fetch = jest.fn(async (input: any, init: any = {}) => {
    const url = String(input);
    const method = init.method || 'GET';
    calls.push({ url, method, headers: init.headers || {}, body: init.body });
    if (init.body && typeof init.body[Symbol.asyncIterator] === 'function') {
      for await (const chunk of init.body) {
        void chunk;
      }
    }

    if (overrides.media && url === overrides.media.url) {
      return method === 'HEAD'
        ? new Response(null, {
            headers: { 'content-length': String(overrides.media.size) },
          })
        : new Response(Buffer.alloc(overrides.media.size), { status: 206 });
    }

    if (url.startsWith('https://www.googleapis.com/upload/youtube/v3/videos')) {
      return new Response('{}', {
        status: 200,
        headers: { location: UPLOAD_URL },
      });
    }

    if (url === UPLOAD_URL) {
      if (String(init.headers['Content-Range']).startsWith('bytes */')) {
        return overrides.probe
          ? overrides.probe()
          : new Response(null, { status: 308 });
      }
      return new Response(
        JSON.stringify({ id: overrides.uploaded?.() || 'video-1' }),
        { status: 200 }
      );
    }

    if (
      url.startsWith('https://www.googleapis.com/youtube/v3/playlistItems') &&
      method === 'GET'
    ) {
      return overrides.playlistItems
        ? overrides.playlistItems(url)
        : new Response(JSON.stringify({ items: [] }), { status: 200 });
    }

    if (
      url.startsWith('https://www.googleapis.com/youtube/v3/playlistItems') &&
      method === 'POST'
    ) {
      return overrides.playlistInsert
        ? overrides.playlistInsert(JSON.parse(init.body))
        : new Response(JSON.stringify({ id: 'item-1' }), { status: 200 });
    }

    if (
      url.startsWith('https://www.googleapis.com/youtube/v3/captions') &&
      method === 'GET'
    ) {
      return overrides.captionsList
        ? overrides.captionsList()
        : new Response(JSON.stringify({ items: [] }), { status: 200 });
    }

    if (
      url.startsWith('https://www.googleapis.com/upload/youtube/v3/captions') &&
      method === 'POST'
    ) {
      return overrides.captionsInsert
        ? overrides.captionsInsert()
        : new Response(JSON.stringify({ id: 'caption-1' }), { status: 200 });
    }

    if (url.startsWith('https://www.googleapis.com/youtube/v3/videos')) {
      const answer =
        method === 'PUT'
          ? overrides.videoUpdate &&
            (() => overrides.videoUpdate!(JSON.parse(init.body)))
          : overrides.videos;
      if (answer) {
        return answer(url);
      }
    }

    if (
      url.startsWith('https://www.googleapis.com/youtube/v3/commentThreads')
    ) {
      const answer =
        method === 'POST'
          ? overrides.commentInsert &&
            (() => overrides.commentInsert!(JSON.parse(init.body)))
          : overrides.comments;
      if (answer) {
        return answer();
      }
      return new Response(
        JSON.stringify(method === 'POST' ? { id: 'comment-1' } : { items: [] }),
        { status: 200 }
      );
    }

    throw new Error(`Unexpected request ${method} ${url}`);
  }) as any;
  return calls;
};

describe('YoutubeProvider', () => {
  const originalFetch = global.fetch;
  const originalUploadDirectory = process.env.UPLOAD_DIRECTORY;
  let directory: string;
  let videoPath: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'youtube-spec-'));
    videoPath = join(directory, 'episode.mp4');
    writeFileSync(videoPath, Buffer.alloc(1024, 1));
    process.env.UPLOAD_DIRECTORY = directory;
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    global.fetch = originalFetch;
    process.env.UPLOAD_DIRECTORY = originalUploadDirectory;
    rmSync(directory, { recursive: true, force: true });
    jest.restoreAllMocks();
  });

  const publish = (settings: Partial<YoutubeSettingsDto>) =>
    new YoutubeProvider().post(
      'channel-1',
      'token',
      [
        {
          id: 'post-1',
          message: 'Episode description',
          settings: {
            title: 'Episode',
            type: 'public',
            selfDeclaredMadeForKids: 'no',
            tags: [],
            ...settings,
          } as YoutubeSettingsDto,
          media: [{ type: 'video', path: videoPath }],
        },
      ],
      {} as any
    );

  const sessionRequest = (calls: Call[]) => {
    const call = calls.find((c) =>
      c.url.startsWith('https://www.googleapis.com/upload/youtube/v3/videos')
    )!;
    return {
      query: new URL(call.url).searchParams,
      body: JSON.parse(call.body),
    };
  };

  describe('a video of the local storage', () => {
    const env = {
      FRONTEND_URL: process.env.FRONTEND_URL,
      STORAGE_PROVIDER: process.env.STORAGE_PROVIDER,
    };
    const url = 'https://app.example/uploads/2026/12/22/episode.mp4';
    const uploadedBytes = (calls: Call[]) =>
      calls
        .filter((call) => call.url === UPLOAD_URL)
        .map((call) => call.headers['Content-Range'])
        .filter((range) => !range.startsWith('bytes */'));

    beforeEach(() => {
      process.env.FRONTEND_URL = 'https://app.example';
      process.env.STORAGE_PROVIDER = 'local';
      mkdirSync(join(directory, '2026/12/22'), { recursive: true });
      writeFileSync(
        join(directory, '2026/12/22/episode.mp4'),
        Buffer.alloc(2048, 1)
      );
    });

    afterEach(() => {
      Object.entries(env).forEach(([key, value]) => {
        if (value === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = value;
        }
      });
    });

    it('is read from the disk and not through the public address', async () => {
      const calls = mockGoogle();
      videoPath = url;

      await publish({});

      expect(calls.filter((call) => call.url.startsWith(url))).toEqual([]);
      expect(uploadedBytes(calls)).toEqual(['bytes 0-2047/2048']);
    });

    it.each([
      [
        'the file is on another machine',
        () => rmSync(join(directory, '2026'), { recursive: true }),
      ],
      [
        'the storage is not the local one',
        () => (process.env.STORAGE_PROVIDER = 'cloudflare'),
      ],
    ])('is read from its address when %s', async (_name, change) => {
      const calls = mockGoogle({ media: { url, size: 4096 } });
      videoPath = url;
      change();

      await publish({});

      expect(uploadedBytes(calls)).toEqual(['bytes 0-4095/4096']);
    });

    it('never leaves the upload directory', async () => {
      const outside = 'https://app.example/uploads/../outside.mp4';
      const calls = mockGoogle({ media: { url: outside, size: 4096 } });
      videoPath = outside;

      await publish({});

      expect(uploadedBytes(calls)).toEqual(['bytes 0-4095/4096']);
    });
  });

  describe('upload fields', () => {
    it('sends the category and languages in the snippet when they are set', async () => {
      const calls = mockGoogle();

      await publish({
        categoryId: '1',
        defaultLanguage: 'tr',
        defaultAudioLanguage: 'tr',
      });

      const { body } = sessionRequest(calls);
      expect(body.snippet).toMatchObject({
        categoryId: '1',
        defaultLanguage: 'tr',
        defaultAudioLanguage: 'tr',
      });
    });

    it('leaves the category and languages out when they are empty', async () => {
      const calls = mockGoogle();

      await publish({ categoryId: '', defaultLanguage: '' });

      const { body } = sessionRequest(calls);
      expect(body.snippet).not.toHaveProperty('categoryId');
      expect(body.snippet).not.toHaveProperty('defaultLanguage');
      expect(body.snippet).not.toHaveProperty('defaultAudioLanguage');
    });

    it('always declares the paid product placement and asks for its part', async () => {
      const calls = mockGoogle();

      await publish({});

      const { query, body } = sessionRequest(calls);
      expect(body.paidProductPlacementDetails).toEqual({
        hasPaidProductPlacement: false,
      });
      expect(query.get('part')!.split(',')).toContain(
        'paidProductPlacementDetails'
      );
    });

    it('declares a paid product placement when it is set', async () => {
      const calls = mockGoogle();

      await publish({ hasPaidProductPlacement: true });

      expect(sessionRequest(calls).body.paidProductPlacementDetails).toEqual({
        hasPaidProductPlacement: true,
      });
    });

    it('turns embedding off when it is turned off', async () => {
      const calls = mockGoogle();

      await publish({ embeddable: false });

      expect(sessionRequest(calls).body.status.embeddable).toBe(false);
    });

    it('leaves embedding to YouTube when it is not set', async () => {
      const calls = mockGoogle();

      await publish({});

      expect(sessionRequest(calls).body.status).not.toHaveProperty(
        'embeddable'
      );
    });

    it('notifies subscribers unless it is turned off', async () => {
      const defaults = mockGoogle();
      await publish({});
      expect(sessionRequest(defaults).query.get('notifySubscribers')).toBe(
        'true'
      );

      const off = mockGoogle();
      await publish({ notifySubscribers: false });
      expect(sessionRequest(off).query.get('notifySubscribers')).toBe('false');
    });
  });

  describe('playlist', () => {
    const inserts = (calls: Call[]) =>
      calls.filter(
        (c) =>
          c.url.startsWith(
            'https://www.googleapis.com/youtube/v3/playlistItems'
          ) && c.method === 'POST'
      );

    it('adds the uploaded video to the playlist once', async () => {
      const calls = mockGoogle();

      const [result] = await publish({
        playlistId: 'PL123',
        playlistPosition: 4,
      });

      expect(result.status).toBe('success');
      expect(result.postId).toBe('video-1');
      expect(inserts(calls)).toHaveLength(1);
      expect(JSON.parse(inserts(calls)[0].body)).toEqual({
        snippet: {
          playlistId: 'PL123',
          position: 4,
          resourceId: { kind: 'youtube#video', videoId: 'video-1' },
        },
      });
    });

    it('does not add the video again when it is already in the playlist', async () => {
      const calls = mockGoogle({
        playlistItems: () =>
          new Response(JSON.stringify({ items: [{ id: 'item-1' }] }), {
            status: 200,
          }),
      });

      await publish({ playlistId: 'PL123' });

      expect(inserts(calls)).toHaveLength(0);
    });

    it('keeps the post successful when the playlist insert fails', async () => {
      const calls = mockGoogle({
        playlistInsert: () =>
          new Response(
            JSON.stringify({
              error: { code: 404, message: 'playlistNotFound' },
            }),
            { status: 404 }
          ),
      });

      const [result] = await publish({ playlistId: 'PL123' });

      expect(inserts(calls)).toHaveLength(2);
      expect(result.note).toContain('the playlist');
      expect(result.status).toBe('success');
      expect(result.releaseURL).toBe('https://www.youtube.com/watch?v=video-1');
    });

    it('adds the video once when YouTube takes it and answers with an error', async () => {
      const items: any[] = [];
      mockGoogle({
        playlistItems: () => new Response(JSON.stringify({ items })),
        playlistInsert: (body) => {
          items.push(body);
          return new Response('{"error":{"message":"backend"}}', {
            status: 500,
          });
        },
      });

      const [result] = await publish({ playlistId: 'PL123' });

      expect(items).toHaveLength(1);
      expect(result.note).toBeUndefined();
    });

    it('adds the video without its place when the playlist sorts itself', async () => {
      const refused = [
        () =>
          new Response(
            JSON.stringify({
              error: { code: 400, errors: [{ reason: 'manualSortRequired' }] },
            }),
            { status: 400 }
          ),
        () => new Response(JSON.stringify({ id: 'item-1' }), { status: 200 }),
      ];
      const calls = mockGoogle({ playlistInsert: () => refused.shift()!() });

      const [result] = await publish({
        playlistId: 'PL123',
        playlistPosition: 0,
      });

      const inserts = calls
        .filter(
          (c) =>
            c.method === 'POST' && c.url.includes('/youtube/v3/playlistItems')
        )
        .map((c) => JSON.parse(c.body).snippet);
      expect(inserts).toHaveLength(2);
      expect(inserts[0].position).toBe(0);
      expect(inserts[1]).not.toHaveProperty('position');
      expect(result.note).toBeFalsy();
    });

    it('takes a thumbnail that could not be read for no token problem', async () => {
      const refresh = jest
        .spyOn(YoutubeProvider.prototype, 'refreshToken')
        .mockRejectedValue(new Error('not expected'));
      jest
        .spyOn(YoutubeProvider.prototype as any, 'getSsrfSafeAxios')
        .mockReturnValue(async () => {
          throw Object.assign(new Error('ENOTFOUND'), {
            statuses: { 401: 'Unauthorized' },
          });
        });

      await expect(
        new YoutubeProvider().finalizePost(
          'token',
          {
            videoId: 'video-1',
            thumbnail: 'https://cdn.test/a.jpg',
            postDbId: 'post-1',
          } as any,
          {} as any
        )
      ).rejects.toMatchObject({
        type: 'published_with_error',
        message: expect.stringContaining('could not read the thumbnail'),
      });
      expect(refresh).not.toHaveBeenCalled();
    });

    describe('when the token ran out during the upload', () => {
      const extras = {
        playlistId: 'PL123',
        captions: '1\n00:00:01,000 --> 00:00:02,000\nMerhaba',
        captions_language: 'tr',
      };
      const google = () => {
        const answer = (body: object) => () =>
          calls[calls.length - 1].headers.Authorization === 'Bearer new-token'
            ? new Response(JSON.stringify(body), { status: 200 })
            : new Response(
                JSON.stringify({
                  error: { code: 401, status: 'UNAUTHENTICATED' },
                }),
                { status: 401 }
              );
        const calls: Call[] = mockGoogle({
          playlistItems: answer({ items: [] }),
          playlistInsert: answer({ id: 'item-1' }),
          captionsList: answer({ items: [] }),
          captionsInsert: answer({ id: 'caption-1' }),
        });
        return calls;
      };
      const created = (calls: Call[]) =>
        calls.filter((c) =>
          c.url.startsWith(
            'https://www.googleapis.com/upload/youtube/v3/videos'
          )
        );

      it('adds the playlist and the captions with a new one', async () => {
        jest
          .spyOn(YoutubeProvider.prototype, 'refreshToken')
          .mockResolvedValue({ accessToken: 'new-token' } as any);
        const calls = google();

        const [result] = await publish(extras);

        expect(result.status).toBe('success');
        expect(result.note).toBeFalsy();
        expect(inserts(calls)).toHaveLength(1);
        expect(created(calls)).toHaveLength(1);
      });

      it('waits for the processing of a live video without a new one', async () => {
        jest
          .spyOn(YoutubeProvider.prototype, 'refreshToken')
          .mockRejectedValue(new Error('invalid_grant'));
        global.fetch = jest.fn(
          async () =>
            new Response(JSON.stringify({ error: { code: 401 } }), {
              status: 401,
            })
        ) as any;

        const check = await new YoutubeProvider().checkPostStatus(
          'token',
          { videoId: 'video-1', thumbnail: 'https://cdn.test/a.jpg' } as any,
          {} as any
        );

        expect(check.status).toBe('pending');
      });

      it('keeps the live video whose thumbnail got no new one', async () => {
        jest
          .spyOn(YoutubeProvider.prototype, 'refreshToken')
          .mockRejectedValue(new Error('invalid_grant'));
        jest
          .spyOn(YoutubeProvider.prototype, 'runInConcurrent')
          .mockRejectedValue(new RefreshToken('youtube', '{}', '{}'));

        await expect(
          new YoutubeProvider().finalizePost(
            'token',
            {
              videoId: 'video-1',
              thumbnail: 'https://cdn.test/a.jpg',
              postDbId: 'post-1',
            } as any,
            {} as any
          )
        ).rejects.toMatchObject({
          type: 'published_with_error',
          releaseURL: 'https://www.youtube.com/watch?v=video-1',
          message: expect.stringContaining('reconnect'),
        });
      });

      it('keeps the live video when there is no new one', async () => {
        jest
          .spyOn(YoutubeProvider.prototype, 'refreshToken')
          .mockRejectedValue(new Error('invalid_grant'));
        const calls = google();

        const [result] = await publish(extras);

        expect(result.releaseURL).toBe(
          'https://www.youtube.com/watch?v=video-1'
        );
        expect(result.note).toContain('the playlist and the captions');
        expect(created(calls)).toHaveLength(1);
      });
    });

    it('adds the video when the status check finds the upload completed', async () => {
      const calls = mockGoogle({
        probe: () =>
          new Response(JSON.stringify({ id: 'video-1' }), { status: 200 }),
      });
      const provider = new YoutubeProvider();
      const pendingData = {
        uploadUri: UPLOAD_URL,
        videoSize: 1024,
        path: videoPath,
        uploadedBytes: 1024,
        thumbnail: '',
        playlistId: 'PL123',
      };

      const check = await provider.checkPostStatus(
        'token',
        pendingData,
        {} as any
      );
      expect(check.status).toBe('ready');
      expect(inserts(calls)).toHaveLength(0);

      const result = await provider.finalizePost(
        'token',
        (check as any).pendingData,
        {} as any
      );
      expect(result).toEqual({
        status: 'completed',
        postId: 'video-1',
        releaseURL: 'https://www.youtube.com/watch?v=video-1',
      });
      expect(inserts(calls)).toHaveLength(1);
    });

    it('does not touch playlists without a playlist', async () => {
      const calls = mockGoogle();

      await publish({});

      expect(
        calls.filter((c) => c.url.includes('/youtube/v3/playlistItems'))
      ).toHaveLength(0);
    });
  });

  describe('captions', () => {
    const SRT = '1\n00:00:00,000 --> 00:00:02,000\nMerhaba dünya\n';

    const inserts = (calls: Call[]) =>
      calls.filter(
        (c) =>
          c.url.startsWith(
            'https://www.googleapis.com/upload/youtube/v3/captions'
          ) && c.method === 'POST'
      );

    const metadata = (call: Call) =>
      JSON.parse(String(call.body).match(/\r\n\r\n(\{[\s\S]*?\})\r\n--/)![1]);

    it('uploads the SRT as a published track once the video is uploaded', async () => {
      const calls = mockGoogle();

      const [result] = await publish({
        captions: SRT,
        captions_language: 'tr',
        captions_name: 'Türkçe',
      });

      expect(result.status).toBe('success');
      const [insert] = inserts(calls);
      expect(new URL(insert.url).searchParams.get('uploadType')).toBe(
        'multipart'
      );
      expect(new URL(insert.url).searchParams.get('part')).toBe('snippet');
      expect(insert.headers['Content-Type']).toMatch(
        /^multipart\/related; boundary=/
      );
      expect(metadata(insert)).toEqual({
        snippet: {
          videoId: 'video-1',
          language: 'tr',
          name: 'Türkçe',
          isDraft: false,
        },
      });
      expect(String(insert.body)).toContain(SRT);
    });

    it('sends an empty track name when none is set', async () => {
      const calls = mockGoogle();

      await publish({ captions: SRT, captions_language: 'tr' });

      expect(metadata(inserts(calls)[0]).snippet.name).toBe('');
    });

    it('does not add a second track in a language that already has one', async () => {
      const calls = mockGoogle({
        captionsList: () =>
          new Response(
            JSON.stringify({
              items: [{ snippet: { language: 'tr', trackKind: 'standard' } }],
            }),
            { status: 200 }
          ),
      });

      const [result] = await publish({
        captions: SRT,
        captions_language: 'tr',
      });

      expect(inserts(calls)).toHaveLength(0);
      expect(result.status).toBe('success');
    });

    it('adds the track next to an automatic one of the same language', async () => {
      const calls = mockGoogle({
        captionsList: () =>
          new Response(
            JSON.stringify({
              items: [{ snippet: { language: 'tr', trackKind: 'asr' } }],
            }),
            { status: 200 }
          ),
      });

      await publish({ captions: SRT, captions_language: 'tr' });

      expect(inserts(calls)).toHaveLength(1);
    });

    it('keeps the post successful when the track is refused', async () => {
      const calls = mockGoogle({
        captionsInsert: () =>
          new Response(
            JSON.stringify({
              error: { code: 403, message: 'forbidden' },
            }),
            { status: 403 }
          ),
      });

      const [result] = await publish({
        captions: SRT,
        captions_language: 'tr',
      });

      expect(inserts(calls)).toHaveLength(1);
      expect(result).toMatchObject({
        status: 'success',
        releaseURL: 'https://www.youtube.com/watch?v=video-1',
      });
      expect(console.warn).toHaveBeenCalledWith(
        'YouTube did not add the captions to the video',
        expect.objectContaining({ videoId: 'video-1' })
      );
      expect(result.note).toBe(
        'Your post is live, but YouTube did not take the captions. Please add what is missing on YouTube.'
      );
    });

    it('names everything YouTube refused in one note', async () => {
      const refused = () =>
        new Response(JSON.stringify({ error: { code: 403 } }), { status: 403 });
      mockGoogle({ captionsInsert: refused, playlistInsert: refused });

      const [result] = await publish({
        captions: SRT,
        captions_language: 'tr',
        playlistId: 'PL123',
      });

      expect(result).toMatchObject({
        status: 'success',
        note: 'Your post is live, but YouTube did not take the playlist and the captions. Please add what is missing on YouTube.',
      });
    });

    it.each([
      ['', 'standard', undefined],
      [
        ', but not for its automatic one',
        'asr',
        expect.stringContaining('the captions'),
      ],
    ])(
      'leaves no note when YouTube kept the track and answered with an error%s',
      async (_name, trackKind, note) => {
        const answers = [
          new Response('{"error":{"message":"backend"}}', { status: 500 }),
          new Response(
            JSON.stringify({
              error: { code: 409, errors: [{ reason: 'captionExists' }] },
            }),
            { status: 409 }
          ),
        ];
        mockGoogle({
          captionsInsert: () => answers.shift()!,
          captionsList: () =>
            new Response(
              JSON.stringify({
                items:
                  answers.length < 2
                    ? [{ snippet: { language: 'tr', trackKind } }]
                    : [],
              })
            ),
        });

        const [result] = await publish({
          captions: SRT,
          captions_language: 'tr',
        });

        expect(answers).toHaveLength(0);
        expect(result.note).toEqual(note);
      }
    );

    it('leaves no note when YouTube took the captions', async () => {
      mockGoogle();

      const [result] = await publish({
        captions: SRT,
        captions_language: 'tr',
      });

      expect(result.note).toBeUndefined();
    });

    it('uploads the track when the status check finds the upload completed', async () => {
      const calls = mockGoogle({
        probe: () =>
          new Response(JSON.stringify({ id: 'video-1' }), { status: 200 }),
      });
      const provider = new YoutubeProvider();

      const check = await provider.checkPostStatus(
        'token',
        {
          uploadUri: UPLOAD_URL,
          videoSize: 1024,
          path: videoPath,
          uploadedBytes: 1024,
          thumbnail: '',
          captions: SRT,
          captionsLanguage: 'tr',
        },
        {} as any
      );
      expect(check.status).toBe('ready');
      expect(inserts(calls)).toHaveLength(0);

      const result = await provider.finalizePost(
        'token',
        (check as any).pendingData,
        {} as any
      );
      expect(result.status).toBe('completed');
      expect(inserts(calls)).toHaveLength(1);
    });

    it('does not touch captions without an SRT', async () => {
      const calls = mockGoogle();

      await publish({ captions_language: 'tr' });

      expect(
        calls.filter((c) => c.url.includes('/youtube/v3/captions'))
      ).toHaveLength(0);
    });

    it('uploads a track to a video published outside of Postiz', async () => {
      const calls = mockGoogle();

      const result = await new YoutubeProvider().uploadCaptions(
        'token',
        'video-7',
        { srt: SRT, language: 'tr' },
        {} as any
      );

      expect(result).toBe('uploaded');
      expect(metadata(inserts(calls)[0]).snippet.videoId).toBe('video-7');
    });

    it('requires a language for the captions', () => {
      const errors = validateSync(
        plainToInstance(YoutubeSettingsDto, {
          title: 'Episode',
          type: 'public',
          captions: SRT,
        })
      );

      expect(errors.map((e) => e.property)).toContain('captions_language');
    });

    it('refuses captions the publish workflow could not carry', () => {
      const errors = validateSync(
        plainToInstance(YoutubeSettingsDto, {
          title: 'Episode',
          type: 'public',
          captions: SRT + 'ş'.repeat(62_000),
          captions_language: 'tr',
        })
      );

      expect(errors.map((e) => e.property)).toContain('captions');
    });

    it('refuses captions without SRT timings', () => {
      const errors = validateSync(
        plainToInstance(YoutubeSettingsDto, {
          title: 'Episode',
          type: 'public',
          captions: 'Merhaba dünya',
          captions_language: 'tr',
        })
      );

      expect(errors.map((e) => e.property)).toContain('captions');
    });
  });

  describe('the link to the next video', () => {
    const json = (body: any, status = 200) =>
      new Response(JSON.stringify(body), { status });
    const item = (
      videoId: string,
      videoPublishedAt?: string,
      privacyStatus = 'public',
      videoOwnerChannelId = 'channel-1'
    ) => ({
      snippet: { videoOwnerChannelId },
      contentDetails: {
        videoId,
        ...(videoPublishedAt ? { videoPublishedAt } : {}),
      },
      status: { privacyStatus },
    });
    // the new video first, then the one before it
    const NEW = {
      publishedAt: '2026-12-19T17:00:00Z',
      privacyStatus: 'public',
    };
    const previous =
      (
        snippet: Record<string, any> = {},
        { publishedAt, privacyStatus } = NEW
      ) =>
      (url: string) =>
        new URL(url).searchParams.get('id') === 'video-1'
          ? json({
              items: [
                {
                  snippet: { publishedAt, channelId: 'channel-1' },
                  status: { privacyStatus },
                },
              ],
            })
          : json({
              items: [
                {
                  id: new URL(url).searchParams.get('id'),
                  snippet: {
                    title: 'Episode 11',
                    description: 'What happened before',
                    categoryId: '24',
                    tags: ['show', 'episode'],
                    defaultLanguage: 'tr',
                    defaultAudioLanguage: 'tr',
                    channelTitle: 'not a field of an update',
                    ...snippet,
                  },
                },
              ],
            });
    // the playlist is asked for this video first, then for its videos
    const playlist = (items: any[]) => {
      let asked = 0;
      return () => json({ items: asked++ ? items : [] });
    };
    const updates = (calls: Call[]) =>
      calls
        .filter(
          ({ url, method }) => method === 'PUT' && url.includes('/v3/videos')
        )
        .map(({ body }) => JSON.parse(body));
    const settings = {
      playlistId: 'playlist-1',
      next_video_label: 'Sonraki bölüm',
      defaultAudioLanguage: 'tr',
    };
    const videos = [
      item('episode-10', '2026-12-05T17:00:00Z'),
      item('episode-11', '2026-12-12T17:00:00Z'),
      item('behind-the-scenes', '2026-12-15T17:00:00Z', 'unlisted'),
      item('removed'),
      item('video-1', '2026-12-19T17:00:00Z'),
    ];

    it('is added to the description of the video published before it', async () => {
      const calls = mockGoogle({
        playlistItems: playlist(videos),
        videos: previous(),
        videoUpdate: () => json({}),
      });

      const [response] = await publish(settings);

      expect(updates(calls)).toEqual([
        {
          id: 'episode-11',
          snippet: {
            title: 'Episode 11',
            description:
              'What happened before\n\nSonraki bölüm: https://youtu.be/video-1',
            categoryId: '24',
            tags: ['show', 'episode'],
            defaultLanguage: 'tr',
            defaultAudioLanguage: 'tr',
          },
        },
      ]);
      expect(response).toMatchObject({ status: 'success', note: undefined });
    });

    it('is added once', async () => {
      const calls = mockGoogle({
        playlistItems: playlist(videos),
        videos: previous({
          description: 'Before\n\nSonraki bölüm: https://youtu.be/video-1',
        }),
      });

      const [response] = await publish(settings);

      expect(updates(calls)).toEqual([]);
      expect(response.note).toBeUndefined();
    });

    it('takes the place of the link to a video that is gone', async () => {
      const calls = mockGoogle({
        playlistItems: playlist(videos),
        videos: previous({
          description:
            'Before\n\nSonraki bölüm: https://youtu.be/removed\n#episode',
        }),
        videoUpdate: () => json({}),
      });

      await publish(settings);

      expect(updates(calls)[0].snippet.description).toBe(
        'Before\n\nSonraki bölüm: https://youtu.be/video-1\n#episode'
      );
    });

    it('stays the same when the video is finished twice', async () => {
      let description = 'Before';
      const calls = mockGoogle({
        playlistItems: playlist(videos),
        videos: (url) => previous({ description })(url),
        videoUpdate: (body) => {
          description = body.snippet.description;
          return json({});
        },
      });

      await publish(settings);
      await publish(settings);

      expect(updates(calls)).toHaveLength(1);
    });

    it('goes the right way when the later of two episodes is ready first', async () => {
      const published: Record<string, string> = {
        'episode-4': '2026-12-12T17:00:00Z',
        'episode-5': '2026-12-19T17:05:00Z',
        'episode-6': '2026-12-19T17:06:00Z',
      };
      const descriptions: Record<string, string> = {};
      const list = ['episode-4'];
      const uploads = ['episode-5', 'episode-6'];
      mockGoogle({
        uploaded: () => uploads.shift()!,
        playlistItems: (url) => {
          const only = new URL(url).searchParams.get('videoId');
          return json({
            items: list
              .filter((id) => !only || id === only)
              .map((id) => item(id, published[id])),
          });
        },
        playlistInsert: (body) => {
          list.push(body.snippet.resourceId.videoId);
          return json({});
        },
        videos: (url) => {
          const id = new URL(url).searchParams.get('id')!;
          return json({
            items: [
              {
                snippet: {
                  title: id,
                  description: descriptions[id] || '',
                  channelId: 'channel-1',
                  publishedAt: published[id],
                },
                status: { privacyStatus: 'public' },
                processingDetails: { processingStatus: 'succeeded' },
              },
            ],
          });
        },
        videoUpdate: (body) => {
          descriptions[body.id] = body.snippet.description;
          return json({});
        },
      });
      const provider = new YoutubeProvider();
      const upload = async () => {
        const [{ pendingData }] = await provider.postPending(
          'channel-1',
          'token',
          [
            {
              id: 'post-1',
              message: '',
              settings: { title: 'Episode', type: 'public', ...settings },
              media: [{ type: 'video', path: videoPath }],
            },
          ] as any,
          {} as any
        );
        const waiting: any = await provider.finalizePost(
          'token',
          pendingData,
          {} as any
        );
        expect(waiting.status).toBe('pending');
        return waiting.pendingData;
      };
      const [fifth, sixth] = [await upload(), await upload()];

      await provider.finalizePost('token', sixth, {} as any);
      await provider.finalizePost('token', fifth, {} as any);

      expect(descriptions).toEqual({
        'episode-4': 'Sonraki bölüm: https://youtu.be/episode-5',
        'episode-5': 'Sonraki bölüm: https://youtu.be/episode-6',
      });
      expect(list).toEqual(['episode-4', 'episode-5', 'episode-6']);
    });

    it('is checked only with the playlist its field is shown for', () => {
      const errors = (settings: Record<string, any>) =>
        validateSync(
          plainToInstance(YoutubeSettingsDto, {
            title: 'Episode',
            type: 'public',
            tags: [],
            ...settings,
          })
        ).flatMap((error) => Object.values(error.constraints || {}));

      // the fields that belong to a playlist or to captions are hidden too
      const hidden = { playlistPosition: 1.5, captions_name: 'a'.repeat(160) };
      expect(errors(hidden)).toEqual([]);
      expect(
        errors({
          ...hidden,
          playlistId: 'playlist-1',
          captions: '1\n00:00:01,000 --> 00:00:02,000\nMerhaba',
          captions_language: 'tr',
        })
      ).toHaveLength(2);

      const next_video_label = 'Sonraki bölüm >';
      expect(errors({ next_video_label, playlistId: 'playlist-1' })).toEqual([
        'The text of the link cannot contain <, > or a line break.',
      ]);
      expect(errors({ next_video_label })).toEqual([]);
      expect(errors(settings)).toEqual([]);
    });

    it('is a note on the post when YouTube does not list the video', async () => {
      const calls = mockGoogle({
        playlistItems: playlist(videos),
        videos: () => json({ items: [] }),
      });
      const provider = new YoutubeProvider();
      const done: any = await provider.finalizePost(
        'token',
        {
          videoId: 'video-1',
          playlistId: 'playlist-1',
          nextVideoLabel: 'Next',
          audioLanguage: 'tr',
        } as any,
        {} as any
      );

      expect(done.status).toBe('completed');
      expect(done.note).toContain('the link on the previous video');
      expect(updates(calls)).toEqual([]);
    });

    it.each([
      [
        'a video that came out after it',
        item('episode-13', '2026-12-19T17:00:30Z'),
      ],
      [
        'a video of another channel',
        item('guest', '2026-12-18T17:00:00Z', 'public', 'channel-2'),
      ],
    ])('passes over %s', async (_case, other) => {
      const calls = mockGoogle({
        playlistItems: playlist([...videos, other]),
        videos: previous(),
        videoUpdate: () => json({}),
      });

      await publish(settings);

      expect(updates(calls).map(({ id }) => id)).toEqual(['episode-11']);
    });

    it('is not added when YouTube did not make the video public', async () => {
      const calls = mockGoogle({
        playlistItems: playlist(videos),
        videos: previous({}, { ...NEW, privacyStatus: 'private' }),
      });

      const [response] = await publish(settings);

      expect(updates(calls)).toEqual([]);
      expect(response.note).toBeUndefined();
    });

    it.each([
      ['without its text', { next_video_label: '' }],
      ['of a video that is not public', { type: 'unlisted' }],
      ['without a playlist', { playlistId: undefined }],
    ])('is not looked for %s', async (_case, change) => {
      const calls = mockGoogle({ playlistItems: playlist(videos) });

      await publish({ ...settings, ...change } as any);

      expect(
        calls.filter(({ url }) =>
          url.startsWith('https://www.googleapis.com/youtube/v3/videos')
        )
      ).toEqual([]);
    });

    it('is not added to the first video of a playlist', async () => {
      const calls = mockGoogle({
        playlistItems: playlist([videos[3]]),
        videos: previous(),
      });

      const [response] = await publish(settings);

      expect(updates(calls)).toEqual([]);
      expect(response.note).toBeUndefined();
    });

    it('keeps the post and says so when the description is full', async () => {
      const calls = mockGoogle({
        playlistItems: playlist(videos),
        videos: previous({ description: 'x'.repeat(4990) }),
      });

      const [response] = await publish(settings);

      expect(updates(calls)).toEqual([]);
      expect(response).toMatchObject({ status: 'success', postId: 'video-1' });
      expect(response.note).toContain('the link on the previous video');
    });

    it('takes the spoken language of the new video, or changes nothing', async () => {
      const without = { videos: previous({ defaultAudioLanguage: undefined }) };
      const known = mockGoogle({
        playlistItems: playlist(videos),
        videoUpdate: () => json({}),
        ...without,
      });
      await publish(settings);
      expect(updates(known)[0].snippet.defaultAudioLanguage).toBe('tr');

      const unknown = mockGoogle({
        playlistItems: playlist(videos),
        ...without,
      });
      const [response] = await publish({
        ...settings,
        defaultAudioLanguage: '',
      });
      expect(updates(unknown)).toEqual([]);
      expect(response.note).toContain('the link on the previous video');
    });

    it('keeps the post when YouTube refuses the update', async () => {
      mockGoogle({
        playlistItems: playlist(videos),
        videos: previous(),
        videoUpdate: () => json({ error: { message: 'forbidden' } }, 403),
      });

      const [response] = await publish(settings);

      expect(response).toMatchObject({ status: 'success', postId: 'video-1' });
      expect(response.note).toContain('the link on the previous video');
    });
  });

  describe('the first comment', () => {
    const json = (body: any, status = 200) =>
      new Response(JSON.stringify(body), { status });
    const processed = () =>
      json({
        items: [{ processingDetails: { processingStatus: 'succeeded' } }],
      });
    const inserts = (calls: Call[]) =>
      calls
        .filter(
          ({ url, method }) =>
            method === 'POST' && url.includes('/v3/commentThreads')
        )
        .map(({ body }) => JSON.parse(body));

    it('is written under the video once it was processed', async () => {
      const calls = mockGoogle({ videos: processed });
      const provider = new YoutubeProvider();
      const [response] = await provider.postPending(
        'channel-1',
        'token',
        [
          {
            id: 'post-1',
            message: '',
            settings: {
              title: 'Episode',
              type: 'public',
              first_comment: 'Who was right?',
            },
            media: [{ type: 'video', path: videoPath }],
          },
        ] as any,
        {} as any
      );

      // the upload is done, the comment waits for the processing
      const uploaded: any = await provider.finalizePost(
        'token',
        response.pendingData,
        {} as any
      );
      expect(uploaded.status).toBe('pending');
      expect(inserts(calls)).toEqual([]);

      const checked: any = await provider.checkPostStatus(
        'token',
        uploaded.pendingData,
        {} as any
      );
      expect(checked.status).toBe('ready');
      const done = await provider.finalizePost(
        'token',
        checked.pendingData,
        {} as any
      );

      expect(done).toMatchObject({ status: 'completed', postId: 'video-1' });
      expect(inserts(calls)).toEqual([
        {
          snippet: {
            videoId: 'video-1',
            topLevelComment: { snippet: { textOriginal: 'Who was right?' } },
          },
        },
      ]);
    });

    it('is not written a second time', async () => {
      const calls = mockGoogle({
        videos: processed,
        comments: () =>
          json({
            items: [
              {
                snippet: {
                  topLevelComment: {
                    snippet: { textOriginal: 'Who was right?' },
                  },
                },
              },
            ],
          }),
      });

      await publish({ first_comment: 'Who was right?' });

      expect(inserts(calls)).toEqual([]);
    });

    it('is written once when YouTube takes it and answers with an error', async () => {
      // YouTube gives the line ends back in its own way
      const written: string[] = [];
      const calls = mockGoogle({
        videos: processed,
        comments: () =>
          json({
            items: written.map((textOriginal) => ({
              snippet: { topLevelComment: { snippet: { textOriginal } } },
            })),
          }),
        commentInsert: (body) => {
          written.push(
            body.snippet.topLevelComment.snippet.textOriginal.replace(
              /\r\n/g,
              '\n'
            )
          );
          return json({ error: { message: 'backend' } }, 500);
        },
      });

      const [response] = await publish({
        first_comment: 'Who was right?\r\nTell us.',
      });
      await publish({ first_comment: 'Who was right?\r\nTell us.' });

      expect(inserts(calls)).toHaveLength(1);
      expect(response.note).toBeUndefined();
    });

    it('is looked for once more after the second error', async () => {
      let tries = 0;
      const calls = mockGoogle({
        videos: processed,
        comments: () =>
          json({
            items:
              tries < 2
                ? []
                : [
                    {
                      snippet: {
                        topLevelComment: {
                          snippet: { textOriginal: 'Who was right?' },
                        },
                      },
                    },
                  ],
          }),
        commentInsert: () => {
          tries++;
          return json({ error: { message: 'backend' } }, 500);
        },
      });

      const [response] = await publish({ first_comment: 'Who was right?' });

      expect(inserts(calls)).toHaveLength(2);
      expect(response.note).toBeUndefined();
    });

    it('is tried once more when YouTube did not take it', async () => {
      let tries = 0;
      const calls = mockGoogle({
        videos: processed,
        commentInsert: () =>
          tries++ ? json({}) : json({ error: { message: 'backend' } }, 500),
      });

      const [response] = await publish({ first_comment: 'Who was right?' });

      expect(inserts(calls)).toHaveLength(2);
      expect(response.note).toBeUndefined();
    });

    it('keeps the post and says so when YouTube refuses it', async () => {
      mockGoogle({
        videos: processed,
        commentInsert: () => json({ error: { message: 'forbidden' } }, 403),
      });

      const [response] = await publish({ first_comment: 'Who was right?' });

      expect(response).toMatchObject({ status: 'success', postId: 'video-1' });
      expect(response.note).toContain('the first comment');
    });

    it('is refused with a video that takes no comments', () => {
      const errors = (settings: Record<string, any>) =>
        validateSync(
          plainToInstance(YoutubeSettingsDto, {
            title: 'Episode',
            type: 'public',
            tags: [],
            ...settings,
          })
        ).map((error) => error.property);

      expect(errors({ first_comment: 'Hello' })).toEqual([]);
      expect(errors({ first_comment: 'x'.repeat(2001) })).toEqual([
        'first_comment',
      ]);
      expect(
        errors({ first_comment: 'Hello', selfDeclaredMadeForKids: 'yes' })
      ).toEqual(['first_comment']);
      expect(errors({ first_comment: 'Hello', type: 'private' })).toEqual([
        'first_comment',
      ]);
      expect(errors({ first_comment: '', type: 'private' })).toEqual([]);
    });
  });
});

describe('YoutubeProvider post analytics', () => {
  const PUBLISHED = '2026-12-01T10:00:00Z';

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const reportRows: Record<string, { headers: string[]; rows: any[][] }> = {
    basic: {
      headers: [
        'engagedViews',
        'shares',
        'averageViewDuration',
        'averageViewPercentage',
        'estimatedMinutesWatched',
        'subscribersGained',
      ],
      rows: [[900, 12, 48, 37.5, 720, 6]],
    },
    elapsedVideoTimeRatio: {
      headers: [
        'elapsedVideoTimeRatio',
        'audienceWatchRatio',
        'relativeRetentionPerformance',
      ],
      rows: [
        [0.01, 1.2, 0.7],
        [0.5, 0.6, 0.6],
        [1, 0.3, 0.5],
      ],
    },
    subscribedStatus: {
      headers: ['subscribedStatus', 'views'],
      rows: [
        ['SUBSCRIBED', 300],
        ['UNSUBSCRIBED', 900],
      ],
    },
  };

  const mockYoutube = (
    query: (params: any) => any = (params) => {
      const report = reportRows[params.dimensions || 'basic'];
      return {
        data: {
          columnHeaders: report.headers.map((name) => ({ name })),
          rows: report.rows,
        },
      };
    },
    duration = 'PT1M'
  ) => {
    const { google } = jest.requireActual('googleapis');
    const reports = jest.fn(async (params: any) => query(params));
    jest.spyOn(google, 'youtube').mockReturnValue({
      videos: {
        list: jest.fn(async () => ({
          data: {
            items: [
              {
                snippet: { publishedAt: PUBLISHED },
                contentDetails: { duration },
                statistics: {
                  viewCount: '1200',
                  likeCount: '40',
                  commentCount: '5',
                  favoriteCount: '0',
                },
              },
            ],
          },
        })),
      },
    } as any);
    jest
      .spyOn(google, 'youtubeAnalytics')
      .mockReturnValue({ reports: { query: reports } } as any);
    return reports;
  };

  const load = () =>
    new YoutubeProvider().postAnalytics('channel-1', 'token', 'video-1', 7);

  const byKey = (metrics: any[], key: string) =>
    metrics.find((metric) => metric.key === key);

  it('gives the view duration of the channel as seconds, not as a percentage', async () => {
    mockYoutube(() => ({
      data: {
        columnHeaders: [
          { name: 'day' },
          { name: 'averageViewDuration' },
          { name: 'averageViewPercentage' },
        ],
        rows: [['2026-12-21', 48, 37.5]],
      },
    }));

    const metrics: any[] = await new YoutubeProvider().analytics(
      'channel-1',
      'token',
      7
    );

    const [duration, percentage] = [
      'Average View Duration',
      'Average View Percentage',
    ].map((label) => metrics.find((metric) => metric.label === label));
    expect(duration).toMatchObject({ aggregation: 'average' });
    expect(duration).not.toHaveProperty('average');
    expect(percentage).toMatchObject({ average: true });
  });

  it('reads the episode metrics of the whole life of the video', async () => {
    const reports = mockYoutube();

    const metrics = await load();

    const basic = reports.mock.calls
      .map(([params]) => params)
      .find((params) => !params.dimensions);
    expect(basic).toMatchObject({
      ids: 'channel==MINE',
      filters: 'video==video-1',
      startDate: '2026-11-30',
    });
    expect(basic.metrics.split(',').sort()).toEqual(
      reportRows.basic.headers.slice().sort()
    );

    const totals = Object.fromEntries(
      metrics
        .filter((metric) => !metric.curve)
        .map((metric) => [metric.key, metric.data[0].total])
    );
    expect(totals).toEqual({
      views: '1200',
      likes: '40',
      comments: '5',
      favorites: '0',
      engaged_views: '900',
      shares: '12',
      average_watch_time_seconds: '48',
      average_view_percentage: '37.5',
      watch_time_minutes: '720',
      subscribers_gained: '6',
      retention_30s: '0.6',
      relative_retention: '0.6',
    });
    expect(byKey(metrics, 'average_view_percentage').average).toBe(true);
  });

  it('draws the audience retention along the video', async () => {
    const reports = mockYoutube();

    const retention = byKey(await load(), 'audience_retention');

    expect(
      reports.mock.calls.find(
        ([params]) => params.dimensions === 'elapsedVideoTimeRatio'
      )?.[0]
    ).toMatchObject({
      metrics: 'audienceWatchRatio,relativeRetentionPerformance',
      filters: 'video==video-1',
    });
    expect(retention.curve).toEqual([
      { position: 0.01, value: 1.2 },
      { position: 0.5, value: 0.6 },
      { position: 1, value: 0.3 },
    ]);
    expect(retention.data).toEqual([]);
    expect(retention.curveSeconds).toBe(60);
  });

  it('marks the numbers YouTube Analytics has days later', async () => {
    mockYoutube();

    const metrics = await load();

    expect(
      metrics.filter((metric) => !metric.delayed).map((metric) => metric.key)
    ).toEqual(['views', 'likes', 'comments', 'favorites']);
  });

  describe('of the first days', () => {
    const FILE = 'https://youtubereporting.googleapis.com/v1/media/file-';
    const json = (body: any, status = 200) =>
      new Response(JSON.stringify(body), { status });
    const report = (day: number, change: Record<string, any> = {}) => ({
      id: `report-${day}`,
      // midnight in California
      startTime: `2026-12-0${day}T08:00:00Z`,
      createTime: `2026-12-0${day + 2}T10:00:00Z`,
      downloadUrl: `${FILE}${day}`,
      ...change,
    });
    const file = (...rows: string[]) =>
      [
        'date,channel_id,video_id,video_thumbnail_impressions,video_thumbnail_impressions_ctr',
        ...rows,
      ].join('\n') + '\n';

    // a list of what the Reporting API was asked for
    const mockReporting = (
      options: {
        jobs?: any[];
        reports?: any[];
        files?: Record<string, string>;
        status?: number;
      } = {}
    ) => {
      const calls: string[] = [];
      global.fetch = jest.fn(async (input: any, init: any = {}) => {
        const url = String(input);
        calls.push(`${init.method || 'GET'} ${url}`);
        if (options.status) {
          return json({ error: { message: 'disabled' } }, options.status);
        }
        if (url === 'https://youtubereporting.googleapis.com/v1/jobs') {
          return init.method === 'POST'
            ? json({ id: 'job-new' })
            : json({ jobs: options.jobs });
        }
        if (url.includes('/v1/jobs/job-1/reports')) {
          const query = new URL(url).searchParams;
          return json({
            reports: options.reports!.filter(
              ({ startTime }) =>
                new Date(startTime) >=
                  new Date(query.get('startTimeAtOrAfter')!) &&
                new Date(startTime) < new Date(query.get('startTimeBefore')!)
            ),
          });
        }
        return new Response(options.files![url.replace(FILE, '')]);
      }) as any;
      return calls;
    };
    const originalFetch = global.fetch;

    const late = (postId = 'video-1', internalId = 'channel-1') =>
      new YoutubeProvider().delayedPostAnalytics(
        'token',
        postId,
        new Date(PUBLISHED),
        new Date('2026-12-02T10:00:00Z'),
        { internalId } as any
      );
    const totals = (metrics: any[]) =>
      Object.fromEntries(
        metrics
          .filter((metric) => !metric.curve)
          .map((metric) => [metric.key, metric.data[0].total])
      );
    const job = { id: 'job-1', reportTypeId: 'channel_reach_basic_a1' };

    afterEach(() => {
      global.fetch = originalFetch;
      (ioRedis as any).data.clear();
    });

    it('asks for the whole days of California the period touches', async () => {
      const reports = mockYoutube();
      mockReporting({
        jobs: [job],
        reports: [report(1), report(2)],
        files: {
          1: file(),
          2: file(),
        },
      });

      const { metrics, missing } = await late();

      expect(missing).toBe(false);
      expect(
        reports.mock.calls.map(([params]) => [params.startDate, params.endDate])
      ).toEqual([
        ['2026-12-01', '2026-12-02'],
        ['2026-12-01', '2026-12-02'],
      ]);
      expect(metrics.map((metric) => metric.key)).toEqual([
        'engaged_views',
        'shares',
        'average_watch_time_seconds',
        'average_view_percentage',
        'watch_time_minutes',
        'subscribers_gained',
        'audience_retention',
        'retention_30s',
        'relative_retention',
      ]);
    });

    it('adds the thumbnail impressions of the days and their click rate', async () => {
      mockYoutube();
      const calls = mockReporting({
        jobs: [{ id: 'other', reportTypeId: 'channel_basic_a3' }, job],
        reports: [
          report(1),
          report(1, {
            id: 'report-1b',
            createTime: '2026-12-09T10:00:00Z',
            downloadUrl: `${FILE}1b`,
          }),
          report(2),
        ],
        files: {
          1: file('20261201,channel-1,video-1,1,0.5'),
          '1b': file(
            '20261201,channel-1,video-1,1000,0.05',
            '20261201,channel-1,video-2,10,0.1'
          ),
          2: file('20261202,channel-1,video-1,3000,0.03'),
        },
      });

      const { metrics, missing } = await late();

      expect(missing).toBe(false);
      expect(totals(metrics)).toMatchObject({
        thumbnail_impressions: '4000',
        thumbnail_click_rate: '0.035',
      });
      // the last file of a day replaces the ones before it
      expect(calls.filter((call) => call.includes(FILE))).toEqual([
        `GET ${FILE}1b`,
        `GET ${FILE}2`,
      ]);

      // the files have every video, they are not read again for the next one
      calls.length = 0;
      expect(totals((await late('video-2')).metrics)).toMatchObject({
        thumbnail_impressions: '10',
        thumbnail_click_rate: '0.1',
      });
      expect(calls.filter((call) => call.includes(FILE))).toEqual([]);
    });

    it('reads a click rate given in percent', async () => {
      mockYoutube();
      mockReporting({
        jobs: [job],
        reports: [report(1), report(2)],
        files: {
          1: file(
            '20261201,channel-1,video-1,1000,0.5',
            '20261201,channel-1,video-2,1000,4.5'
          ),
          2: file(),
        },
      });

      expect(totals((await late()).metrics).thumbnail_click_rate).toBe('0.005');
    });

    it('knows from any file that the click rates are percentages', async () => {
      mockYoutube();
      const reporting = (rate: string) => ({
        jobs: [job],
        reports: [report(1), report(2)],
        files: {
          1: file('20261201,channel-1,video-1,1000,0.8'),
          2: file(`20261202,channel-1,video-1,1000,${rate}`),
        },
      });
      mockReporting(reporting('4'));
      expect(totals((await late()).metrics).thumbnail_click_rate).toBe('0.024');

      // another channel had only quiet days
      mockReporting(reporting('0.6'));
      const { metrics } = await late('video-1', 'channel-2');
      expect(totals(metrics).thumbnail_click_rate).toBe('0.007');
    });

    it('reads the percentages of a small channel', async () => {
      mockYoutube();
      mockReporting({
        jobs: [job],
        reports: [report(1), report(2)],
        files: { 1: file('20261201,channel-1,video-1,80,4.5'), 2: file() },
      });

      expect(totals((await late()).metrics).thumbnail_click_rate).toBe('0.045');
    });

    it('waits rather than keep a click rate above 100%', async () => {
      mockYoutube();
      mockReporting({
        jobs: [job],
        reports: [report(1), report(2)],
        files: { 1: file('20261201,channel-1,video-1,4,4.5'), 2: file() },
      });

      const { metrics, missing } = await late();

      expect(missing).toBe(true);
      expect(totals(metrics)).not.toHaveProperty('thumbnail_click_rate');
    });

    it('does not take one odd row for a percentage', async () => {
      mockYoutube();
      mockReporting({
        jobs: [job],
        reports: [report(1), report(2)],
        files: {
          1: file(
            '20261201,channel-1,video-1,1000,0.05',
            '20261201,channel-1,video-2,1,2',
            '20261201,channel-1,video-3,10,1.2'
          ),
          2: file(),
        },
      });

      expect(totals((await late()).metrics).thumbnail_click_rate).toBe('0.05');
    });

    it('leaves out a number YouTube has no value for', async () => {
      mockYoutube((params) => ({
        data: {
          columnHeaders: [{ name: 'engagedViews' }, { name: 'shares' }],
          rows: params.dimensions ? [] : [[900, null]],
        },
      }));
      mockReporting({ status: 403 });

      expect(totals((await late()).metrics)).toEqual({ engaged_views: '900' });
    });

    it('waits when a file has other columns', async () => {
      mockYoutube();
      mockReporting({
        jobs: [job],
        reports: [report(1), report(2)],
        files: {
          1: file(),
          2: 'date,video_id,impressions\n20261202,video-1,5\n',
        },
      });

      const { metrics, missing } = await late();

      expect(missing).toBe(true);
      expect(totals(metrics)).not.toHaveProperty('thumbnail_impressions');
    });

    it('leaves out the first 30 seconds when the curve has no point near them', async () => {
      // 90 minutes: the points are 54 seconds apart
      mockYoutube(undefined, 'PT1H30M');
      mockReporting({ status: 403 });

      const keys = Object.keys(totals((await late()).metrics));

      expect(keys).not.toContain('retention_30s');
      expect(keys).toContain('relative_retention');
    });

    it('gives no comparison with similar videos when YouTube has none', async () => {
      mockYoutube((params) => ({
        data: {
          columnHeaders: reportRows.elapsedVideoTimeRatio.headers.map(
            (name) => ({ name })
          ),
          rows: params.dimensions
            ? reportRows.elapsedVideoTimeRatio.rows.map(([at, watched]) => [
                at,
                watched,
                null,
              ])
            : [],
        },
      }));
      mockReporting({ status: 403 });

      const keys = Object.keys(totals((await late()).metrics));

      expect(keys).not.toContain('relative_retention');
      expect(keys).toContain('retention_30s');
    });

    it.each([
      ['the first time', {}],
      [
        'when its job is over',
        { jobs: [{ ...job, expireTime: '2026-11-01T00:00:00Z' }] },
      ],
    ])(
      'asks YouTube for the files %s and waits for them',
      async (_case, jobs) => {
        mockYoutube();
        const calls = mockReporting(jobs);

        const { metrics, missing } = await late();

        expect(missing).toBe(true);
        expect(calls[1]).toBe(
          'POST https://youtubereporting.googleapis.com/v1/jobs'
        );
        expect(totals(metrics)).not.toHaveProperty('thumbnail_impressions');
        expect(totals(metrics)).toHaveProperty('watch_time_minutes');
      }
    );

    it.each([
      [
        'a day has no file yet',
        {
          jobs: [job],
          reports: [report(1)],
          files: { 1: file('20261201,channel-1,video-1,5,0.1') },
        },
      ],
      ['the Reporting API is off', { status: 403 }],
    ])('gives no impressions and waits while %s', async (_case, options) => {
      mockYoutube();
      mockReporting(options as any);

      const { metrics, missing } = await late();

      expect(missing).toBe(true);
      expect(totals(metrics)).not.toHaveProperty('thumbnail_impressions');
      expect(totals(metrics)).toHaveProperty('watch_time_minutes');
    });

    it('waits when YouTube Analytics has nothing yet', async () => {
      mockYoutube(() => ({ data: { columnHeaders: [], rows: [] } }));
      mockReporting({
        jobs: [job],
        reports: [report(1), report(2)],
        files: {
          1: file(),
          2: file(),
        },
      });

      expect(await late()).toEqual({ metrics: [], missing: true });
    });
  });

  it('splits the views between subscribers and other viewers', async () => {
    mockYoutube();

    const views = byKey(await load(), 'views');

    expect(views.breakdowns).toEqual([
      {
        label: 'Subscription',
        values: [
          { label: 'Subscribers', total: '300' },
          { label: 'Not subscribed', total: '900' },
        ],
      },
    ]);
  });

  it('keeps the video statistics when YouTube Analytics answers nothing', async () => {
    mockYoutube(() => {
      throw Object.assign(new Error('Forbidden'), {
        response: { status: 403 },
      });
    });

    const metrics = await load();

    expect(metrics.map((metric) => metric.key)).toEqual([
      'views',
      'likes',
      'comments',
      'favorites',
    ]);
  });
});

describe('YoutubeProvider.checkChannel', () => {
  const check = (err?: any) => {
    jest
      .spyOn(OAuth2Client.prototype, 'refreshAccessToken')
      .mockImplementation(async () => {
        if (err) {
          throw err;
        }
        return { credentials: {} };
      });
    return new YoutubeProvider().checkChannel('token', {
      refreshToken: 'refresh',
    } as any);
  };

  afterEach(() => jest.restoreAllMocks());

  it('takes only a revoked grant as an answer', async () => {
    await expect(check()).resolves.toBeUndefined();
    await expect(
      check({ response: { data: { error: 'invalid_grant' } } })
    ).rejects.toMatchObject({ type: 'refresh_token' });
    await expect(check(new Error('ETIMEDOUT'))).rejects.toThrow('ETIMEDOUT');
  });
});

describe('YoutubeProvider.channelVideos', () => {
  const originalFetch = global.fetch;
  const ago = (days: number) =>
    new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

  afterEach(() => {
    global.fetch = originalFetch;
  });

  const mock = (
    pages: { id: string; days: number }[][],
    details: Record<string, Record<string, any>> = {}
  ) => {
    const calls: URL[] = [];
    global.fetch = jest.fn(async (input: any) => {
      const url = new URL(String(input));
      calls.push(url);
      const page = Number(url.searchParams.get('pageToken') || 0);
      const body = url.pathname.endsWith('/channels')
        ? {
            items: [
              { contentDetails: { relatedPlaylists: { uploads: 'UU1' } } },
            ],
          }
        : url.pathname.endsWith('/playlistItems')
        ? {
            items: pages[page].map((video) => ({
              contentDetails: {
                videoId: video.id,
                videoPublishedAt: ago(video.days),
              },
            })),
            ...(pages[page + 1] ? { nextPageToken: String(page + 1) } : {}),
          }
        : {
            items: url.searchParams
              .get('id')!
              .split(',')
              .map((id) => ({
                id,
                snippet: {
                  title: `Title ${id}`,
                  publishedAt: ago(
                    pages.flat().find((video) => video.id === id)!.days
                  ),
                  thumbnails: { medium: { url: `https://i.ytimg/${id}.jpg` } },
                },
                contentDetails: { duration: 'PT1M35S' },
                statistics: {
                  viewCount: '1200',
                  likeCount: '30',
                  commentCount: '0',
                },
                status: { privacyStatus: 'public' },
                ...details[id],
              })),
          };
      return new Response(JSON.stringify(body), { status: 200 });
    }) as any;
    return calls;
  };

  it('lists the videos of the period with their counts', async () => {
    mock([
      [
        { id: 'a', days: 1 },
        { id: 'old', days: 40 },
      ],
    ]);

    expect(
      await new YoutubeProvider().channelVideos('UC1', 'token', 30)
    ).toEqual([
      {
        id: 'a',
        title: 'Title a',
        create_time: expect.any(String),
        duration: 95,
        share_url: 'https://www.youtube.com/watch?v=a',
        cover_image_url: 'https://i.ytimg/a.jpg',
        view_count: 1200,
        like_count: 30,
        comment_count: 0,
        share_count: null,
      },
    ]);
  });

  it('lists nothing for a channel that never uploaded', async () => {
    global.fetch = jest.fn(async (input: any) =>
      String(input).includes('/channels?')
        ? new Response(
            JSON.stringify({
              items: [
                { contentDetails: { relatedPlaylists: { uploads: 'UU1' } } },
              ],
            }),
            { status: 200 }
          )
        : new Response(
            JSON.stringify({
              error: { code: 404, errors: [{ reason: 'playlistNotFound' }] },
            }),
            { status: 404 }
          )
    ) as any;

    expect(
      await new YoutubeProvider().channelVideos('channel-1', 'token', 30)
    ).toEqual([]);
  });

  it('gives no number for a count YouTube hides', async () => {
    mock([[{ id: 'a', days: 1 }]], { a: { statistics: { viewCount: '5' } } });

    const [video] = await new YoutubeProvider().channelVideos(
      'UC1',
      'token',
      30
    );

    expect(video).toMatchObject({
      view_count: 5,
      like_count: null,
      comment_count: null,
    });
  });

  it('leaves out the videos nobody can see yet', async () => {
    mock([[{ id: 'a', days: 1 }]], {
      a: { status: { privacyStatus: 'private' } },
    });

    expect(
      await new YoutubeProvider().channelVideos('UC1', 'token', 30)
    ).toEqual([]);
  });

  it('reads the next page only while the period goes on', async () => {
    const calls = mock([
      [{ id: 'a', days: 1 }],
      [
        { id: 'b', days: 2 },
        { id: 'old', days: 40 },
      ],
      [{ id: 'older', days: 50 }],
    ]);

    const videos = await new YoutubeProvider().channelVideos(
      'UC1',
      'token',
      30
    );

    expect(videos.map((video) => video.id)).toEqual(['a', 'b']);
    expect(
      calls.filter((url) => url.pathname.endsWith('/playlistItems'))
    ).toHaveLength(2);
  });
});

describe('YoutubeProvider.viewerCountries', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.useRealTimers();
  });

  const mock = (body: object, status = 200) => {
    const answer = jest.fn(
      async (_url: any, _init?: any) =>
        new Response(JSON.stringify(body), { status })
    );
    global.fetch = answer as any;
    return answer;
  };
  const report = (rows: any[][]) => ({
    columnHeaders: [
      'country',
      'views',
      'estimatedMinutesWatched',
      'averageViewPercentage',
    ].map((name) => ({ name })),
    rows,
  });

  it('asks YouTube Analytics for the days of California by country', async () => {
    jest.useFakeTimers({
      // the 24th in Istanbul and UTC, still the 23rd in California
      now: new Date('2026-12-24T05:00:00.000Z'),
      doNotFake: ['nextTick', 'setImmediate'],
    });
    const calls = mock(
      report([
        ['TR', 900, 700, 41.25],
        // YouTube could not tell the country
        ['ZZ', 50, 20, 30],
        ['DE', 60, 90, 104],
      ])
    );

    expect(
      await new YoutubeProvider().viewerCountries('UC1', 'token', 90)
    ).toEqual([
      {
        country: 'TR',
        views: 900,
        minutesWatched: 700,
        averageWatched: 0.4125,
      },
      { country: 'DE', views: 60, minutesWatched: 90, averageWatched: 1.04 },
    ]);

    const [address, init] = calls.mock.calls[0];
    const url = new URL(String(address));
    expect(`${url.origin}${url.pathname}`).toBe(
      'https://youtubeanalytics.googleapis.com/v2/reports'
    );
    expect(Object.fromEntries(url.searchParams)).toEqual({
      ids: 'channel==MINE',
      startDate: '2026-09-24',
      endDate: '2026-12-23',
      metrics: 'views,estimatedMinutesWatched,averageViewPercentage',
      dimensions: 'country',
      sort: '-views',
    });
    expect(init.headers).toEqual({ Authorization: 'Bearer token' });
  });

  it('has nothing for a channel nobody watched', async () => {
    mock({ columnHeaders: [] });

    expect(
      await new YoutubeProvider().viewerCountries('UC1', 'token', 90)
    ).toEqual([]);
  });

  it('says that a token is old and why YouTube refused', async () => {
    mock({ error: { status: 'UNAUTHENTICATED' } }, 401);
    await expect(
      new YoutubeProvider().viewerCountries('UC1', 'token', 90)
    ).rejects.toBeInstanceOf(RefreshToken);

    mock(
      { error: { message: 'Not enabled', status: 'PERMISSION_DENIED' } },
      403
    );
    await expect(
      new YoutubeProvider().viewerCountries('UC1', 'token', 90)
    ).rejects.toBeInstanceOf(BadBody);
  });

  it('tells what led the viewers to the videos, the rare ways as one', async () => {
    const calls = mock({
      columnHeaders: [
        'insightTrafficSourceType',
        'views',
        'estimatedMinutesWatched',
      ].map((name) => ({ name })),
      rows: [
        ['YT_SEARCH', 40, 30],
        ['LIVE_REDIRECT', 3, 2],
        ['SHORTS', 900, 200],
        // one YouTube adds later
        ['SOMETHING_NEW', 4, 1],
      ],
    });

    expect(
      await new YoutubeProvider().viewerSources('UC1', 'token', 90)
    ).toEqual([
      { label: 'Shorts feed', views: 900, minutesWatched: 200 },
      { label: 'YouTube search', views: 40, minutesWatched: 30 },
      { label: 'Other', views: 7, minutesWatched: 3 },
    ]);

    const { searchParams } = new URL(String(calls.mock.calls[0][0]));
    expect(searchParams.get('dimensions')).toBe('insightTrafficSourceType');
    expect(searchParams.get('metrics')).toBe('views,estimatedMinutesWatched');
  });

  it('tells the words the viewers searched for', async () => {
    const calls = mock({
      columnHeaders: ['insightTrafficSourceDetail', 'views'].map((name) => ({
        name,
      })),
      rows: [
        ['masal dinle', 25],
        ['uyku masalı', 9],
      ],
    });

    expect(
      await new YoutubeProvider().viewerSearches('UC1', 'token', 90)
    ).toEqual([
      { text: 'masal dinle', views: 25 },
      { text: 'uyku masalı', views: 9 },
    ]);

    const { searchParams } = new URL(String(calls.mock.calls[0][0]));
    // YouTube refuses this report without a sort and for more than 25 rows
    expect(Object.fromEntries(searchParams)).toMatchObject({
      dimensions: 'insightTrafficSourceDetail',
      filters: 'insightTrafficSourceType==YT_SEARCH',
      metrics: 'views',
      sort: '-views',
      maxResults: '25',
    });
  });

  it('gives the address of a second of a video', () => {
    expect(new YoutubeProvider().videoUrlAt('a-b_1', 95)).toBe(
      'https://www.youtube.com/watch?v=a-b_1&t=95s'
    );
  });
});

describe('YoutubeProvider comments and languages', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
  });

  const mock = (answer: (url: URL, body: any) => object | string) => {
    const calls: { url: URL; method: string; body: any; token: string }[] = [];
    global.fetch = jest.fn(async (input: any, init: any = {}) => {
      const url = new URL(String(input));
      const body = init.body && JSON.parse(init.body);
      calls.push({
        url,
        method: init.method || 'GET',
        body,
        token: init.headers?.Authorization,
      });
      const data = answer(url, body);
      return data instanceof Response
        ? data
        : new Response(typeof data === 'string' ? data : JSON.stringify(data), {
            status: 200,
          });
    }) as any;
    return calls;
  };

  const comment = (id: string, author: string, minute: number) => ({
    id,
    snippet: {
      textDisplay: `Text ${id}`,
      authorDisplayName: `@${author}`,
      authorChannelId: { value: author },
      publishedAt: `2026-12-20T10:${String(minute).padStart(2, '0')}:00Z`,
    },
  });

  it('lists the newest comments of all videos with their replies', async () => {
    const calls = mock((url) => {
      if (url.pathname.endsWith('/videos')) {
        return { items: [{ id: 'v1', snippet: { title: 'Episode 4' } }] };
      }
      if (url.pathname.endsWith('/comments')) {
        return {
          items: [comment('t1.r2', 'UC1', 9), comment('t1.r1', 'viewer', 5)],
        };
      }
      return {
        items: [
          {
            snippet: {
              videoId: 'v1',
              canReply: true,
              totalReplyCount: 2,
              topLevelComment: comment('t1', 'viewer', 1),
            },
            // the platform gives a part of the replies only
            replies: { comments: [comment('t1.r1', 'viewer', 5)] },
          },
          {
            snippet: {
              canReply: false,
              totalReplyCount: 0,
              topLevelComment: comment('t2', 'other', 0),
            },
          },
        ],
      };
    });

    expect(await new YoutubeProvider().channelComments('UC1', 'token')).toEqual(
      [
        {
          id: 't1',
          text: 'Text t1',
          author: '@viewer',
          createdAt: '2026-12-20T10:01:00.000Z',
          own: false,
          url: 'https://www.youtube.com/watch?v=v1&lc=t1',
          canReply: true,
          post: {
            title: 'Episode 4',
            url: 'https://www.youtube.com/watch?v=v1',
          },
          replies: [
            expect.objectContaining({ id: 't1.r1', own: false }),
            {
              id: 't1.r2',
              text: 'Text t1.r2',
              author: '@UC1',
              createdAt: '2026-12-20T10:09:00.000Z',
              own: true,
            },
          ],
        },
        expect.objectContaining({
          id: 't2',
          canReply: false,
          url: null,
          post: { title: '', url: null },
          replies: [],
        }),
      ]
    );
    const { searchParams } = calls[0].url;
    expect(searchParams.get('allThreadsRelatedToChannelId')).toBe('UC1');
    expect(searchParams.get('order')).toBe('time');
    expect(searchParams.get('textFormat')).toBe('plainText');
    // the second thread needs no look at its replies
    expect(calls).toHaveLength(3);
  });

  it('answers a comment once, whatever YouTube says', async () => {
    const calls = mock(() => ({ id: 't1.r3' }));
    expect(
      await new YoutubeProvider().replyToComment('token', 't1', 'Thanks!')
    ).toEqual({ id: 't1.r3' });
    expect(calls[0]).toMatchObject({
      method: 'POST',
      token: 'Bearer token',
      body: { snippet: { parentId: 't1', textOriginal: 'Thanks!' } },
    });

    // it can be there although the answer is an error
    for (const answer of [
      () => new Response('{"error":{"message":"backend"}}', { status: 500 }),
      () => new Response(null, { status: 204 }),
      () => {
        throw new TypeError('fetch failed');
      },
    ]) {
      const failed = mock(answer);
      await expect(
        new YoutubeProvider().replyToComment('token', 't1', 'Thanks!')
      ).rejects.toBeInstanceOf(UnknownOutcome);
      expect(failed).toHaveLength(1);
    }
  });

  it('says that a token is old and why a reply was refused', async () => {
    const reply = () =>
      new YoutubeProvider().replyToComment('token', 't1', 'Thanks!');
    mock(() => new Response('{"error":{"code":401}}', { status: 401 }));
    await expect(reply()).rejects.toBeInstanceOf(RefreshToken);

    mock(() => new Response('{"error":{"message":"closed"}}', { status: 403 }));
    await expect(reply()).rejects.toMatchObject({
      constructor: BadBody,
      details: [
        expect.objectContaining({ json: expect.stringContaining('closed') }),
      ],
    });
  });

  it.each([
    // a rejected comment is listed nowhere, so nobody could show it again
    [true, 'heldForReview'],
    [false, 'published'],
  ])('hides a comment (%s) with the status %s', async (hidden, status) => {
    const calls = mock(() => new Response(null, { status: 204 }));

    await new YoutubeProvider().hideComment('token', 't1.r1', hidden);

    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ method: 'POST', token: 'Bearer token' });
    expect(calls[0].url.pathname).toBe(
      '/youtube/v3/comments/setModerationStatus'
    );
    expect(Object.fromEntries(calls[0].url.searchParams)).toEqual({
      id: 't1.r1',
      moderationStatus: status,
    });
  });

  it('keeps the other comments when the replies to one can not be read', async () => {
    mock((url) =>
      url.pathname.endsWith('/comments')
        ? new Response('{"error":{"message":"gone"}}', { status: 404 })
        : {
            items: [
              {
                snippet: {
                  canReply: true,
                  totalReplyCount: 9,
                  topLevelComment: comment('t1', 'viewer', 1),
                },
                replies: { comments: [comment('t1.r1', 'UC1', 5)] },
              },
            ],
          }
    );
    const [first] = await new YoutubeProvider().channelComments('UC1', 'token');
    expect(first.replies.map(({ id }) => id)).toEqual(['t1.r1']);
  });

  const video = (snippet: object = {}, localizations?: object) => ({
    items: [
      {
        id: 'v1',
        snippet: {
          title: 'Bölüm 4',
          description: 'Açıklama',
          categoryId: '24',
          tags: ['dizi'],
          ...snippet,
        },
        ...(localizations ? { localizations } : {}),
      },
    ],
  });

  it('reads the texts of a video and the languages it has', async () => {
    mock(() =>
      video({ defaultLanguage: 'tr' }, { tr: {}, en: { title: 'Episode 4' } })
    );
    expect(await new YoutubeProvider().videoTexts('token', 'v1')).toEqual({
      title: 'Bölüm 4',
      description: 'Açıklama',
      language: 'tr',
      languages: ['en'],
      languageFixed: true,
      maxTitle: 100,
      maxDescriptionBytes: 5000,
    });

    mock(() => video({ defaultAudioLanguage: 'de' }));
    expect(await new YoutubeProvider().videoTexts('token', 'v1')).toMatchObject(
      { language: 'de', languages: [], languageFixed: false }
    );
  });

  it('reads the captions somebody added, never the automatic ones', async () => {
    const track = (id: string, language: string, trackKind: string) => ({
      id,
      snippet: { language, trackKind },
    });
    let items = [track('auto', 'tr', 'asr'), track('own', 'tr-TR', 'standard')];
    const calls = mock((url) =>
      url.pathname.endsWith('/captions')
        ? { items }
        : '1\n00:00:01,000 --> 00:00:02,000\nMerhaba\n'
    );

    expect(
      await new YoutubeProvider().videoCaptions('token', 'v1', 'tr')
    ).toContain('Merhaba');
    expect(calls[1].url.pathname).toBe('/youtube/v3/captions/own');
    expect(calls[1].url.searchParams.get('tfmt')).toBe('srt');

    items = [track('auto', 'tr', 'asr'), track('en', 'en', 'standard')];
    expect(await new YoutubeProvider().videoCaptions('token', 'v1', 'tr')).toBe(
      ''
    );
  });

  const english = { language: 'en', title: 'Episode 4', description: 'About' };

  it('adds a language and keeps the others and the original texts', async () => {
    const calls = mock((_url, body) =>
      body
        ? {}
        : video({ defaultLanguage: 'tr' }, { ar: { title: 'الحلقة 4' } })
    );
    await new YoutubeProvider().addVideoLanguage('token', 'v1', 'de', english);

    expect(calls[1].method).toBe('PUT');
    // without the snippet nothing of the video itself can change
    expect(calls[1].url.searchParams.get('part')).toBe('localizations');
    expect(calls[1].body).toEqual({
      id: 'v1',
      localizations: {
        ar: { title: 'الحلقة 4' },
        en: { title: 'Episode 4', description: 'About' },
      },
    });
  });

  it('says the language of the original texts when the video has none', async () => {
    const calls = mock((_url, body) => (body ? {} : video()));
    await new YoutubeProvider().addVideoLanguage('token', 'v1', 'tr', english);

    expect(calls[1].url.searchParams.get('part')).toBe('snippet,localizations');
    // an update clears what it leaves out
    expect(calls[1].body.snippet).toEqual({
      title: 'Bölüm 4',
      description: 'Açıklama',
      categoryId: '24',
      tags: ['dizi'],
      defaultLanguage: 'tr',
      defaultAudioLanguage: 'tr',
    });
  });

  it('never replaces the original texts by a translation', async () => {
    const calls = mock(() => video({ defaultLanguage: 'en-US' }));
    await expect(
      new YoutubeProvider().addVideoLanguage('token', 'v1', 'tr', english)
    ).rejects.toThrow('The texts of the video itself are in this language');
    expect(calls).toHaveLength(1);
  });

  it('says that a video is gone', async () => {
    mock(() => ({ items: [] }));
    await expect(
      new YoutubeProvider().videoTexts('token', 'v1')
    ).rejects.toThrow('The video was not found on YouTube');
    await expect(
      new YoutubeProvider().addVideoLanguage('token', 'v1', 'tr', english)
    ).rejects.toThrow('The video was not found on YouTube');
  });
});

describe('YoutubeProvider.changeVideoCover', () => {
  const originalFetch = global.fetch;
  const COVER = 'https://cdn.test/uploads/cover.jpg';
  let read: jest.SpyInstance;

  beforeEach(() => {
    read = jest
      .spyOn(YoutubeProvider.prototype as any, 'readOrFetch')
      .mockResolvedValue(Buffer.from('jpeg'));
  });

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  const mock = (status: number, body: object) => {
    const answer = jest.fn(
      async (..._args: any[]) => new Response(JSON.stringify(body), { status })
    );
    global.fetch = answer as any;
    return answer;
  };
  const change = () =>
    new YoutubeProvider().changeVideoCover('token', 'a-B_1', COVER);
  const refusal = (code: number, reason: string, message: string) => ({
    error: {
      code,
      message,
      errors: [{ message, domain: 'youtube.thumbnail', reason }],
    },
  });

  it('sends the image as the thumbnail of the video', async () => {
    const sent = mock(200, { kind: 'youtube#thumbnailSetResponse' });

    await change();

    expect(read).toHaveBeenCalledWith(COVER);
    expect(sent).toHaveBeenCalledTimes(1);
    const [address, init] = sent.mock.calls[0];
    const url = new URL(address);
    expect(url.origin + url.pathname).toBe(
      'https://www.googleapis.com/upload/youtube/v3/thumbnails/set'
    );
    expect(Object.fromEntries(url.searchParams)).toEqual({
      videoId: 'a-B_1',
      uploadType: 'media',
    });
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({
      Authorization: 'Bearer token',
      'Content-Type': 'application/octet-stream',
    });
    expect(await init.body.text()).toBe('jpeg');
  });

  it.each([
    [
      429,
      'uploadRateLimitExceeded',
      'The user has uploaded too many thumbnails recently. Please try the request again later.',
    ],
    [
      403,
      'forbidden',
      "The authenticated user doesn't have permissions to upload and set custom video thumbnails.",
    ],
    [404, 'videoNotFound', 'The video cannot be found.'],
  ])(
    'asks once and keeps the reason of a %s %s',
    async (status, reason, message) => {
      const sent = mock(status, refusal(status, reason, message));

      const err = await change().catch((e) => e);

      expect(err).toBeInstanceOf(BadBody);
      expect(refusalMessage(err)).toBe(message);
      expect(sent).toHaveBeenCalledTimes(1);
    }
  );

  it('asks for a new token when YouTube refused the old one', async () => {
    mock(401, { error: { code: 401, status: 'UNAUTHENTICATED' } });

    await expect(change()).rejects.toBeInstanceOf(RefreshToken);
  });

  it('sends no image that could not be read', async () => {
    read.mockRejectedValue(new Error('Request failed with status code 404'));
    const sent = mock(200, {});

    await expect(change()).rejects.toMatchObject({
      constructor: BadBody,
      message: 'The image could not be read, upload it again',
    });
    expect(sent).not.toHaveBeenCalled();
  });
});
