import { InstagramProvider } from '@gitroom/nestjs-libraries/integrations/social/instagram.provider';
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
