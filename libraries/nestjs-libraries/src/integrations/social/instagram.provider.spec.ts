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
