import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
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
    playlistItems?: () => Response;
    playlistInsert?: () => Response;
    captionsList?: () => Response;
    captionsInsert?: () => Response;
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
      return new Response(JSON.stringify({ id: 'video-1' }), { status: 200 });
    }

    if (
      url.startsWith('https://www.googleapis.com/youtube/v3/playlistItems') &&
      method === 'GET'
    ) {
      return overrides.playlistItems
        ? overrides.playlistItems()
        : new Response(JSON.stringify({ items: [] }), { status: 200 });
    }

    if (
      url.startsWith('https://www.googleapis.com/youtube/v3/playlistItems') &&
      method === 'POST'
    ) {
      return overrides.playlistInsert
        ? overrides.playlistInsert()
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

      expect(inserts(calls)).toHaveLength(1);
      expect(result.status).toBe('success');
      expect(result.releaseURL).toBe('https://www.youtube.com/watch?v=video-1');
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
      headers: ['elapsedVideoTimeRatio', 'audienceWatchRatio'],
      rows: [
        [0.01, 1.2],
        [0.5, 0.6],
        [1, 0.3],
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
    }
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
      metrics: 'audienceWatchRatio',
      filters: 'video==video-1',
    });
    expect(retention.curve).toEqual([
      { position: 0.01, value: 1.2 },
      { position: 0.5, value: 0.6 },
      { position: 1, value: 0.3 },
    ]);
    expect(retention.data).toEqual([]);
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
