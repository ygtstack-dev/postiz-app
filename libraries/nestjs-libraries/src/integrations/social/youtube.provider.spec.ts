import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { YoutubeProvider } from '@gitroom/nestjs-libraries/integrations/social/youtube.provider';
import { YoutubeSettingsDto } from '@gitroom/nestjs-libraries/dtos/posts/providers-settings/youtube.settings.dto';

jest.mock('@gitroom/helpers/utils/timer', () => ({
  timer: () => Promise.resolve(),
}));

type Call = { url: string; method: string; headers: any; body: any };

const UPLOAD_URL = 'https://upload.youtube.test/session/1';

const mockGoogle = (
  overrides: {
    playlistItems?: () => Response;
    playlistInsert?: () => Response;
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

    if (url.startsWith('https://www.googleapis.com/upload/youtube/v3/videos')) {
      return new Response('{}', {
        status: 200,
        headers: { location: UPLOAD_URL },
      });
    }

    if (url === UPLOAD_URL) {
      if (String(init.headers['Content-Range']).startsWith('bytes */')) {
        return new Response(null, { status: 308 });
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
});
