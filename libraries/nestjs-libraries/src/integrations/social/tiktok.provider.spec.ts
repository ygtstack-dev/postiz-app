import { TiktokProvider } from '@gitroom/nestjs-libraries/integrations/social/tiktok.provider';

jest.mock('@gitroom/helpers/utils/timer', () => ({
  timer: () => Promise.resolve(),
}));

type Call = { url: string; method: string; body: any };

const DAY = 24 * 60 * 60;
const daysAgo = (days: number) => Math.floor(Date.now() / 1000) - days * DAY;

const video = (id: string, age: number, extra: Record<string, any> = {}) => ({
  id,
  title: `Bölüm ${id}`,
  create_time: daysAgo(age),
  duration: 61,
  share_url: `https://www.tiktok.com/@ygtanimasyon/video/${id}`,
  cover_image_url: `https://p16.tiktokcdn.test/${id}.jpeg`,
  view_count: 1200,
  like_count: 80,
  comment_count: 7,
  share_count: 3,
  ...extra,
});

const page = (videos: any[], hasMore: boolean, cursor?: number) =>
  new Response(
    JSON.stringify({
      data: { videos, has_more: hasMore, cursor },
      error: { code: 'ok', message: '' },
    }),
    { status: 200 }
  );

const mockTiktok = (responses: Array<() => Response>) => {
  const calls: Call[] = [];
  global.fetch = jest.fn(async (input: any, init: any = {}) => {
    calls.push({
      url: String(input),
      method: init.method || 'GET',
      body: init.body ? JSON.parse(init.body) : undefined,
    });
    const next = responses.shift();
    if (!next) {
      throw new Error(`unexpected call ${String(input)}`);
    }
    return next();
  }) as any;
  return calls;
};

describe('TiktokProvider.channelVideos', () => {
  const provider = new TiktokProvider();
  const realFetch = global.fetch;

  afterEach(() => {
    global.fetch = realFetch;
  });

  it('pages through the videos of the period with the cursor TikTok returns', async () => {
    const calls = mockTiktok([
      () => page([video('1', 1), video('2', 2)], true, 1700000000000),
      () => page([video('3', 3), video('4', 40)], true, 1600000000000),
    ]);

    const videos = await provider.channelVideos('open-id', 'token', 30);

    expect(videos.map((v) => v.id)).toEqual(['1', '2', '3']);
    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect(call.method).toBe('POST');
      expect(call.url.split('?')[0]).toBe(
        'https://open.tiktokapis.com/v2/video/list/'
      );
      const fields = new URL(call.url).searchParams.get('fields')!.split(',');
      expect(fields).toEqual(
        expect.arrayContaining([
          'id',
          'title',
          'create_time',
          'duration',
          'share_url',
          'cover_image_url',
          'view_count',
          'like_count',
          'comment_count',
          'share_count',
        ])
      );
    }
    expect(calls[0].body).toEqual({ max_count: 20 });
    expect(calls[1].body).toEqual({ max_count: 20, cursor: 1700000000000 });
  });

  it('returns each video with its counts and an ISO date', async () => {
    mockTiktok([() => page([video('1', 1)], false)]);

    const [first] = await provider.channelVideos('open-id', 'token', 7);

    expect(first).toEqual({
      id: '1',
      title: 'Bölüm 1',
      create_time: new Date(daysAgo(1) * 1000).toISOString(),
      duration: 61,
      share_url: 'https://www.tiktok.com/@ygtanimasyon/video/1',
      cover_image_url: 'https://p16.tiktokcdn.test/1.jpeg',
      view_count: 1200,
      like_count: 80,
      comment_count: 7,
      share_count: 3,
    });
  });

  it('stops when TikTok has no more videos', async () => {
    const calls = mockTiktok([() => page([video('1', 1)], false, 1)]);

    expect(await provider.channelVideos('open-id', 'token', 30)).toHaveLength(
      1
    );
    expect(calls).toHaveLength(1);
  });

  it('keeps going past an older pinned video at the top of a page', async () => {
    const calls = mockTiktok([
      () => page([video('pinned', 200), video('1', 1)], true, 5),
      () => page([video('2', 2)], false),
    ]);

    const videos = await provider.channelVideos('open-id', 'token', 30);

    expect(videos.map((v) => v.id)).toEqual(['1', '2']);
    expect(calls).toHaveLength(2);
  });

  it('fills the fields TikTok leaves out', async () => {
    const description = 'ğ'.repeat(149) + 'şüçö';
    mockTiktok([
      () =>
        page(
          [
            {
              id: 99,
              video_description: description,
            },
          ],
          false
        ),
    ]);

    const [first] = await provider.channelVideos('open-id', 'token', 30);

    expect(first).toEqual({
      id: '99',
      title: 'ğ'.repeat(149) + 'ş',
      create_time: null,
      duration: null,
      share_url: null,
      cover_image_url: null,
      view_count: null,
      like_count: null,
      comment_count: null,
      share_count: null,
    });
  });

  it('waits and asks again when TikTok limits the rate', async () => {
    const calls = mockTiktok([
      () =>
        new Response(
          JSON.stringify({
            error: { code: 'rate_limit_exceeded', message: 'slow down' },
          }),
          { status: 429 }
        ),
      () => page([video('1', 1)], false),
    ]);

    const videos = await provider.channelVideos('open-id', 'token', 30);

    expect(videos.map((v) => v.id)).toEqual(['1']);
    expect(calls).toHaveLength(2);
  });
});
