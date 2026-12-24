import { UnknownOutcome } from '@gitroom/nestjs-libraries/integrations/social.abstract';
import { InstagramProvider } from '@gitroom/nestjs-libraries/integrations/social/instagram.provider';
import { InstagramStandaloneProvider } from '@gitroom/nestjs-libraries/integrations/social/instagram.standalone.provider';
import { InstagramDto } from '@gitroom/nestjs-libraries/dtos/posts/providers-settings/instagram.dto';
import { MediaContent } from '@gitroom/nestjs-libraries/integrations/social/social.integrations.interface';

jest.mock('@gitroom/helpers/utils/timer', () => ({
  timer: () => Promise.resolve(),
}));

describe('InstagramProvider', () => {
  const originalFetch = global.fetch;
  let containers: URLSearchParams[];

  beforeEach(() => {
    containers = [];
    global.fetch = jest.fn(async (input: any) => {
      const url = new URL(String(input));
      containers.push(url.searchParams);
      return new Response(
        JSON.stringify({ id: `container-${containers.length}` }),
        { status: 200 }
      );
    }) as any;
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  const createContainers = (
    settings: Partial<InstagramDto>,
    media: MediaContent[]
  ) =>
    new InstagramProvider().postPending(
      'ig-1',
      'token',
      [
        {
          id: 'post-1',
          message: 'Episode caption',
          settings: { post_type: 'post', ...settings } as InstagramDto,
          media,
        },
      ],
      {} as any
    );

  const reel: MediaContent[] = [
    { type: 'video', path: 'https://cdn.test/episode.mp4' },
  ];

  describe('share_to_feed', () => {
    it('shares a Reel to the feed by default', async () => {
      await createContainers({}, reel);

      expect(containers[0].get('media_type')).toBe('REELS');
      expect(containers[0].get('share_to_feed')).toBe('true');
    });

    it('keeps a Reel out of the feed when it is turned off', async () => {
      await createContainers({ share_to_feed: false }, reel);

      expect(containers[0].get('share_to_feed')).toBe('false');
    });

    it('is not sent for a trial Reel', async () => {
      await createContainers({ is_trial_reel: true }, reel);

      expect(containers[0].has('trial_params')).toBe(true);
      expect(containers[0].has('share_to_feed')).toBe(false);
    });

    it('is not sent for a story', async () => {
      await createContainers({ post_type: 'story' }, reel);

      expect(containers[0].get('media_type')).toBe('STORIES');
      expect(containers[0].has('share_to_feed')).toBe(false);
    });

    it('is not sent for carousel items', async () => {
      await createContainers({}, [
        ...reel,
        { type: 'image', path: 'https://cdn.test/cover.jpg' },
      ]);

      expect(containers.every((c) => !c.has('share_to_feed'))).toBe(true);
    });

    it('is not sent for an image post', async () => {
      await createContainers({}, [
        { type: 'image', path: 'https://cdn.test/cover.jpg' },
      ]);

      expect(containers[0].has('share_to_feed')).toBe(false);
    });
  });

  describe('audio_name', () => {
    it('names the original audio of a Reel', async () => {
      await createContainers({ audio_name: 'Kâğıt Gelin · Bölüm 3' }, reel);

      expect(containers[0].get('audio_name')).toBe('Kâğıt Gelin · Bölüm 3');
    });

    it('is not sent for a story, an image post or carousel items', async () => {
      await createContainers({ post_type: 'story', audio_name: 'Ses' }, reel);
      await createContainers({ audio_name: 'Ses' }, [
        { type: 'image', path: 'https://cdn.test/cover.jpg' },
      ]);
      await createContainers({ audio_name: 'Ses' }, [
        ...reel,
        { type: 'image', path: 'https://cdn.test/cover.jpg' },
      ]);

      expect(containers.every((c) => !c.has('audio_name'))).toBe(true);
    });

    it('is not sent when a library audio is attached', async () => {
      await createContainers(
        { audio_name: 'Ses', audio: { id: 'audio-1' } },
        reel
      );

      expect(containers[0].has('audio_configuration')).toBe(true);
      expect(containers[0].has('audio_name')).toBe(false);
    });
  });

  describe('location_id', () => {
    it('tags the location of a Reel and of an image post', async () => {
      await createContainers({ location_id: '110' }, reel);
      await createContainers({ location_id: '110' }, [
        { type: 'image', path: 'https://cdn.test/cover.jpg' },
      ]);

      expect(containers.map((c) => c.get('location_id'))).toEqual([
        '110',
        '110',
      ]);
    });

    it('is not sent for a story or carousel items', async () => {
      await createContainers({ post_type: 'story', location_id: '110' }, reel);
      await createContainers({ location_id: '110' }, [
        ...reel,
        { type: 'image', path: 'https://cdn.test/cover.jpg' },
      ]);

      expect(containers.every((c) => !c.has('location_id'))).toBe(true);
    });
  });
});

describe('InstagramProvider stories', () => {
  const originalFetch = global.fetch;
  const VIDEO = 'https://cdn.test/episode.mp4';
  const PHOTO = 'https://cdn.test/cover.jpg';

  afterEach(() => {
    global.fetch = originalFetch;
  });

  const mockInstagram = (statuses: Record<string, string[]> = {}) => {
    const created: URLSearchParams[] = [];
    const published: string[] = [];
    const reads: Record<string, number> = {};
    const order: string[] = [];

    global.fetch = jest.fn(async (input: any, init: any = {}) => {
      const url = new URL(String(input));
      const method = init.method || 'GET';

      if (url.pathname.endsWith('/ig-1/media') && method === 'POST') {
        created.push(url.searchParams);
        return new Response(
          JSON.stringify({ id: `container-${created.length}` }),
          { status: 200 }
        );
      }

      if (url.pathname.endsWith('/ig-1/media_publish') && method === 'POST') {
        const container = url.searchParams.get('creation_id')!;
        published.push(container);
        order.push(`publish ${container}`);
        return new Response(
          JSON.stringify({ id: container.replace('container', 'media') }),
          { status: 200 }
        );
      }

      const container = url.pathname.match(/\/(container-\d+)$/)?.[1];
      if (container && method === 'GET') {
        if (published.includes(container)) {
          return new Response(JSON.stringify({ status_code: 'PUBLISHED' }), {
            status: 200,
          });
        }
        const list = statuses[container] || ['FINISHED'];
        const status = list[Math.min(reads[container] || 0, list.length - 1)];
        reads[container] = (reads[container] || 0) + 1;
        order.push(`${container} ${status}`);
        return new Response(JSON.stringify({ status_code: status }), {
          status: 200,
        });
      }

      const media = url.pathname.match(/\/(media-\d+)$/)?.[1];
      if (media && url.searchParams.get('fields') === 'permalink') {
        return new Response(
          JSON.stringify({
            permalink: `https://www.instagram.com/stories/show/${media}`,
          }),
          { status: 200 }
        );
      }

      throw new Error(`Unexpected request ${method} ${url.href}`);
    }) as any;

    return { created, published, order };
  };

  const story = (paths: string[]) =>
    new InstagramProvider().post(
      'ig-1',
      'token',
      [
        {
          id: 'post-1',
          message: 'Episode caption',
          settings: {
            post_type: 'story',
            share_to_feed: true,
            audio_name: 'Ses',
          } as InstagramDto,
          media: paths.map((path) => ({
            type: path.endsWith('.mp4')
              ? ('video' as const)
              : ('image' as const),
            path,
          })),
        },
      ],
      { internalId: 'ig-1', profile: 'show' } as any
    );

  it('publishes a video story once Instagram has processed it', async () => {
    const meta = mockInstagram({
      'container-1': ['IN_PROGRESS', 'IN_PROGRESS', 'FINISHED'],
    });

    const [result] = await story([VIDEO]);

    expect(meta.created).toHaveLength(1);
    expect(meta.created[0].get('media_type')).toBe('STORIES');
    expect(meta.created[0].get('video_url')).toBe(VIDEO);
    expect(meta.created[0].has('share_to_feed')).toBe(false);
    expect(meta.created[0].has('audio_name')).toBe(false);
    expect(
      meta.order.slice(0, meta.order.indexOf('publish container-1'))
    ).toContain('container-1 FINISHED');
    expect(meta.published).toEqual(['container-1']);
    expect(result).toEqual({
      id: 'post-1',
      postId: 'media-1',
      releaseURL: 'https://www.instagram.com/stories/show/media-1',
      status: 'success',
    });
  });

  it('publishes an image story', async () => {
    const meta = mockInstagram();

    await story([PHOTO]);

    expect(meta.created[0].get('media_type')).toBe('STORIES');
    expect(meta.created[0].get('image_url')).toBe(PHOTO);
    expect(meta.published).toEqual(['container-1']);
  });

  it('publishes every media as its own story, once each', async () => {
    const meta = mockInstagram({ 'container-2': ['IN_PROGRESS', 'FINISHED'] });

    await story([PHOTO, VIDEO]);

    expect(meta.created.map((c) => c.get('media_type'))).toEqual([
      'STORIES',
      'STORIES',
    ]);
    expect(meta.created.some((c) => c.has('is_carousel_item'))).toBe(false);
    expect(meta.published).toEqual(['container-1', 'container-2']);
  });

  it('fails the post when Instagram could not process the video', async () => {
    const meta = mockInstagram({ 'container-1': ['ERROR'] });

    await expect(story([VIDEO])).rejects.toThrow();

    expect(meta.published).toHaveLength(0);
  });
});

describe('InstagramProvider post analytics keys', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('names every metric of a Reel for machines', async () => {
    global.fetch = jest.fn(async (input: any) => {
      const url = new URL(String(input));
      if (url.searchParams.get('fields') === 'media_product_type') {
        return new Response(JSON.stringify({ media_product_type: 'REELS' }), {
          status: 200,
        });
      }
      const names = (url.searchParams.get('metric') || '').split(',');
      return new Response(
        JSON.stringify({
          data: names.map((name) => ({ name, values: [{ value: 1200 }] })),
        }),
        { status: 200 }
      );
    }) as any;

    const metrics = await new InstagramProvider().postAnalytics(
      'ig-1',
      'token',
      'media-1',
      7
    );

    expect(metrics.map((metric) => metric.key)).toEqual([
      'views',
      'reach',
      'saves',
      'likes',
      'comments',
      'shares',
      'reposts',
      'interactions',
      'average_watch_time_seconds',
      'watch_time_minutes',
      'skip_rate',
    ]);
  });
});

describe('InstagramProvider.channelVideos', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
  });

  const mock = (insights: (id: string) => Response) => {
    const calls: URL[] = [];
    global.fetch = jest.fn(async (input: any) => {
      const url = new URL(String(input));
      calls.push(url);
      if (!url.pathname.endsWith('/media')) {
        return insights(url.pathname.split('/')[2]);
      }
      const media = (id: string, media_type: string) => ({
        id,
        media_type,
        caption: `Text ${id}`,
        permalink: `https://www.instagram.com/reel/${id}/`,
        thumbnail_url: `https://scontent/${id}.jpg`,
        timestamp: new Date().toISOString().replace(/\.\d+Z$/, '+0000'),
        like_count: 12,
        comments_count: 0,
      });
      return new Response(
        JSON.stringify({
          data: [
            media('v1', 'VIDEO'),
            media('i1', 'IMAGE'),
            media('v2', 'VIDEO'),
          ],
        }),
        { status: 200 }
      );
    }) as any;
    return calls;
  };

  const values = (views: number, shares: number) =>
    new Response(
      JSON.stringify({
        data: [
          { name: 'views', values: [{ value: views }] },
          { name: 'shares', values: [{ value: shares }] },
        ],
      }),
      { status: 200 }
    );

  it('lists the videos with their views, a refused one without them', async () => {
    const calls = mock((id) =>
      id === 'v1'
        ? values(500, 4)
        : new Response(JSON.stringify({ error: { code: 100 } }), {
            status: 400,
          })
    );

    const videos = await new InstagramProvider().channelVideos(
      'ig-1',
      'page-token___user-token',
      30
    );

    expect(videos[0]).toEqual({
      id: 'v1',
      title: 'Text v1',
      create_time: expect.stringMatching(/Z$/),
      duration: null,
      share_url: 'https://www.instagram.com/reel/v1/',
      cover_image_url: 'https://scontent/v1.jpg',
      view_count: 500,
      like_count: 12,
      comment_count: 0,
      share_count: 4,
    });
    expect(videos[1]).toMatchObject({
      id: 'v2',
      view_count: null,
      share_count: null,
      like_count: 12,
    });
    expect(videos).toHaveLength(2);
    expect(calls.map((url) => url.searchParams.get('access_token'))).toEqual([
      'page-token',
      'page-token',
      'page-token',
    ]);
  });

  it('checks the channel with the token of the Page', async () => {
    const calls = mock(() => new Response('{"id":"ig-1"}', { status: 200 }));

    await new InstagramProvider().checkChannel('page-token___user-token', {
      internalId: 'ig-1',
    } as any);

    expect(calls[0].searchParams.get('access_token')).toBe('page-token');
  });
});

describe('InstagramProvider comments', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
  });

  const mock = (data: object, status = 200, username = 'show') => {
    const calls: URL[] = [];
    global.fetch = jest.fn(async (input: any) => {
      const url = new URL(String(input));
      calls.push(url);
      return new Response(
        JSON.stringify(
          url.searchParams.get('fields') === 'username' ? { username } : data
        ),
        { status }
      );
    }) as any;
    return calls;
  };

  const media = {
    data: [
      {
        id: 'm1',
        caption: 'Episode 4',
        permalink: 'https://www.instagram.com/reel/m1/',
        comments: {
          data: [
            {
              id: 'c1',
              text: 'Great!',
              username: 'ada',
              timestamp: '2026-12-20T10:00:00+0000',
              replies: {
                data: [
                  {
                    id: 'c3',
                    text: 'Thanks',
                    username: 'show',
                    timestamp: '2026-12-20T12:00:00+0000',
                    hidden: false,
                  },
                  {
                    id: 'c4',
                    text: 'Buy followers',
                    username: 'spam',
                    timestamp: '2026-12-20T13:00:00+0000',
                    hidden: true,
                  },
                ],
              },
            },
          ],
        },
      },
      { id: 'm2' },
    ],
  };

  it('lists the comments of the newest posts with their replies', async () => {
    const calls = mock(media);
    expect(
      await new InstagramProvider().channelComments(
        'ig-1',
        'page-token___user-token',
        // the name it had when it was connected
        { profile: 'old-name' } as any
      )
    ).toEqual([
      {
        id: 'c1',
        text: 'Great!',
        author: '@ada',
        createdAt: '2026-12-20T10:00:00.000Z',
        own: false,
        url: 'https://www.instagram.com/reel/m1/',
        canReply: true,
        post: {
          title: 'Episode 4',
          url: 'https://www.instagram.com/reel/m1/',
        },
        replies: [
          {
            id: 'c3',
            text: 'Thanks',
            author: '@show',
            createdAt: '2026-12-20T12:00:00.000Z',
            own: true,
          },
          {
            id: 'c4',
            text: 'Buy followers',
            author: '@spam',
            createdAt: '2026-12-20T13:00:00.000Z',
            own: false,
            hidden: true,
          },
        ],
      },
    ]);
    expect(calls[0].hostname).toBe('graph.facebook.com');
    expect(calls[0].searchParams.get('access_token')).toBe('page-token');
    // asked for the comments and for their replies
    expect(
      calls[1].searchParams.get('fields')!.match(/\bhidden\b/g)
    ).toHaveLength(2);
  });

  it('uses the name of the connection when the current one can not be read', async () => {
    global.fetch = jest.fn(async (input: any) =>
      new URL(String(input)).searchParams.get('fields') === 'username'
        ? new Response('{"error":{"message":"gone"}}', { status: 404 })
        : new Response(JSON.stringify(media), { status: 200 })
    ) as any;
    const [first] = await new InstagramProvider().channelComments(
      'ig-1',
      'token',
      { profile: 'show' } as any
    );
    expect(first.replies[0].own).toBe(true);
  });

  it('uses the address of Instagram for a channel connected there', async () => {
    const calls = mock(media);
    const provider = new InstagramStandaloneProvider();
    await provider.channelComments('ig-1', 'token', { profile: 'x' } as any);
    await provider.replyToComment('token', 'c1', 'Hi');
    await provider.hideComment('token', 'c1', true);

    expect(calls.map((url) => url.hostname)).toEqual([
      'graph.instagram.com',
      'graph.instagram.com',
      'graph.instagram.com',
      'graph.instagram.com',
    ]);
    expect(calls[2].pathname).toMatch(/\/c1\/replies$/);
    expect(calls[2].searchParams.get('message')).toBe('Hi');
  });

  it.each([true, false])('hides a comment: %s', async (hidden) => {
    const calls = mock({ success: true });

    await new InstagramProvider().hideComment(
      'page-token___user-token',
      'c1',
      hidden
    );

    expect(calls).toHaveLength(1);
    expect((global.fetch as jest.Mock).mock.calls[0][1]).toMatchObject({
      method: 'POST',
    });
    expect(calls[0].hostname).toBe('graph.facebook.com');
    expect(calls[0].pathname).toMatch(/\/c1$/);
    expect(Object.fromEntries(calls[0].searchParams)).toEqual({
      hide: String(hidden),
      access_token: 'page-token',
    });
  });

  it.each([
    ['an error of the server', 500, 'backend'],
    ['an error to try again', 400, 'An unknown error occurred'],
  ])('sends a reply once after %s', async (_name, status, message) => {
    const calls = mock({ error: { message } }, status);
    await expect(
      new InstagramProvider().replyToComment('token', 'c1', 'Hi')
    ).rejects.toBeInstanceOf(UnknownOutcome);
    expect(calls).toHaveLength(1);
  });
});
