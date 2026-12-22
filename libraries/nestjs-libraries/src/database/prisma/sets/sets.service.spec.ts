import { HttpException } from '@nestjs/common';
import { SetsService } from '@gitroom/nestjs-libraries/database/prisma/sets/sets.service';
import { SetsRepository } from '@gitroom/nestjs-libraries/database/prisma/sets/sets.repository';

jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/media/media.service',
  () => ({ MediaService: class {} })
);

const media = {
  holdMediaCleanup: jest.fn((_org: string, run: () => unknown) => run()),
} as any;

describe('SetsService', () => {
  const srt = '1\n00:00:00,000 --> 00:00:02,000\nMerhaba\n';

  const youtube = {
    __type: 'youtube',
    title: 'Bölüm',
    type: 'public',
    categoryId: '22',
    defaultLanguage: 'tr',
    defaultAudioLanguage: 'tr',
    playlistId: 'PL1',
    playlistPosition: 0,
    embeddable: true,
    made_with_ai: false,
    captions: srt,
    captions_language: 'tr',
    captions_name: 'Türkçe',
  };
  const facebook = {
    __type: 'facebook',
    post_type: 'post',
    reels_mode: 'auto',
    made_with_ai: true,
    captions: srt,
    captions_language: 'tr_TR',
  };
  const instagram = {
    __type: 'instagram',
    post_type: 'post',
    share_to_feed: true,
    audio_name: 'Hikaye Stüdyosu',
    made_with_ai: true,
  };

  const content = (...settings: Record<string, any>[]) =>
    JSON.stringify({
      type: 'schedule',
      tags: [],
      posts: settings.map((item, index) => ({
        integration: { id: `channel-${index}` },
        settings: item,
        value: [{ content: '<p>Merhaba</p>', image: [] }],
      })),
    });

  const without = (
    settings: Record<string, any>,
    key: string
  ): Record<string, any> => {
    const { [key]: _, ...rest } = settings;
    return rest;
  };

  const setup = (stored: { id: string; content: string }[] = []) => {
    const repository = {
      createSet: jest.fn().mockResolvedValue({ id: 'set-1' }),
      getSets: jest.fn().mockResolvedValue(stored),
    };
    return { service: new SetsService(repository as any, media), repository };
  };

  it('keeps the captions file of an episode out of a saved set', async () => {
    const { service, repository } = setup();

    await service.createSet('org-1', {
      name: 'Bölüm ayarları',
      content: content(youtube, facebook, instagram),
    });

    const saved = JSON.parse(repository.createSet.mock.calls[0][1].content);
    expect(saved.posts.map((post: any) => post.settings)).toEqual([
      without(youtube, 'captions'),
      without(facebook, 'captions'),
      instagram,
    ]);
    expect(repository.createSet.mock.calls[0][0]).toBe('org-1');
    expect(repository.createSet.mock.calls[0][1].name).toBe('Bölüm ayarları');
  });

  it('saves while the media cleanup waits', async () => {
    const { service, repository } = setup();
    media.holdMediaCleanup.mockImplementationOnce(async () => 'later');

    await service.createSet('org-1', { name: 'Reels', content: '{}' });

    expect(media.holdMediaCleanup).toHaveBeenLastCalledWith(
      'org-1',
      expect.any(Function)
    );
    expect(repository.createSet).not.toHaveBeenCalled();
  });

  it('keeps the rest of the set as it was', async () => {
    const { service, repository } = setup();
    const original = JSON.parse(content(instagram));

    await service.createSet('org-1', {
      name: 'Reels',
      content: JSON.stringify(original),
    });

    expect(JSON.parse(repository.createSet.mock.calls[0][1].content)).toEqual(
      original
    );
  });

  it('stores a set it cannot read as it was sent', async () => {
    const { service, repository } = setup();

    await service.createSet('org-1', { name: 'Eski', content: 'not json' });

    expect(repository.createSet.mock.calls[0][1].content).toBe('not json');
  });

  it('drops the captions file of a set saved before', async () => {
    const { service } = setup([
      { id: 'set-1', content: content(youtube) },
      { id: 'set-2', content: 'not json' },
    ]);

    const [first, second] = await service.getSets('org-1');

    expect(JSON.parse(first.content).posts[0].settings).toEqual(
      without(youtube, 'captions')
    );
    expect(second.content).toBe('not json');
  });
});

describe('SetsService.deleteSet', () => {
  const setup = (count: number) => {
    const deleteMany = jest.fn().mockResolvedValue({ count });
    const service = new SetsService(
      new SetsRepository({ model: { sets: { deleteMany } } } as any),
      media
    );
    return { service, deleteMany };
  };

  it('deletes a set of the organization', async () => {
    const { service, deleteMany } = setup(1);

    expect(await service.deleteSet('org-1', 'set-1')).toEqual({ id: 'set-1' });
    expect(deleteMany).toHaveBeenCalledWith({
      where: { id: 'set-1', organizationId: 'org-1' },
    });
  });

  it('cannot delete a set of another organization', async () => {
    const { service, deleteMany } = setup(0);

    const err: any = await service
      .deleteSet('org-1', 'set-of-org-2')
      .catch((e) => e);

    expect(deleteMany).toHaveBeenCalledWith({
      where: { id: 'set-of-org-2', organizationId: 'org-1' },
    });
    expect(err).toBeInstanceOf(HttpException);
    expect(err.getStatus()).toBe(404);
    expect(err.getResponse()).toEqual({
      code: 'set_not_found',
      message: 'Set not found',
    });
  });
});

describe('SetsService.createSet with an id', () => {
  const setup = (owner?: string) => {
    const upsert = jest.fn().mockResolvedValue({ id: 'set-1' });
    const findUnique = jest
      .fn()
      .mockResolvedValue(owner ? { organizationId: owner } : null);
    const service = new SetsService(
      new SetsRepository({ model: { sets: { upsert, findUnique } } } as any),
      media
    );
    return { service, upsert };
  };
  const body = { id: 'set-1', name: 'Bölüm', content: '{}' };

  it('updates a set of the organization', async () => {
    const { service, upsert } = setup('org-1');

    expect(await service.createSet('org-1', body)).toEqual({ id: 'set-1' });
    expect(upsert).toHaveBeenCalledTimes(1);
  });

  it('creates a set with an id no set has yet', async () => {
    const { service, upsert } = setup();

    await service.createSet('org-1', body);

    expect(upsert).toHaveBeenCalledTimes(1);
  });

  it('answers 404 to the id of a set of another organization', async () => {
    const { service, upsert } = setup('org-2');

    const err: any = await service.createSet('org-1', body).catch((e) => e);

    expect(err).toBeInstanceOf(HttpException);
    expect(err.getStatus()).toBe(404);
    expect(err.getResponse()).toEqual({
      code: 'set_not_found',
      message: 'Set not found',
    });
    expect(upsert).not.toHaveBeenCalled();
  });
});

describe('SetsService.applySet', () => {
  const setup = (content: string) => {
    const getSet = jest.fn(async (org: string, id: string) =>
      org === 'org-1' && id === 'set-1' ? { content } : null
    );
    return new SetsService({ getSet } as any, media);
  };

  const set = JSON.stringify({
    tags: [{ value: 'karadeniz', label: 'karadeniz' }],
    shortLink: true,
    posts: [
      {
        integration: { id: 'channel-1' },
        settings: {
          type: 'public',
          title: 'From the set',
          captions: 'an old file',
        },
        value: [{ content: 'text of the set' }],
      },
    ],
  });

  const post = (settings?: Record<string, any>, id = 'channel-1') => ({
    integration: { id },
    value: [{ content: 'Episode 2' }],
    ...(settings ? { settings } : {}),
  });

  it('starts from the settings of the channel, those of the request win', async () => {
    const body = await setup(set).applySet('org-1', {
      setId: 'set-1',
      type: 'schedule',
      posts: [post({ title: 'Episode 2' }), post()],
    });

    expect(body).toEqual({
      type: 'schedule',
      tags: [{ value: 'karadeniz', label: 'karadeniz' }],
      shortLink: true,
      posts: [
        post({ type: 'public', title: 'Episode 2' }),
        post({ type: 'public', title: 'From the set' }),
      ],
    });
  });

  it('leaves the link field open that is empty in the set, unless the request empties it', async () => {
    const saved = (url: string) =>
      JSON.stringify({
        posts: [{ integration: { id: 'channel-1' }, settings: { url } }],
      });
    const settings = async (url: string, own?: Record<string, any>) =>
      (
        await setup(saved(url)).applySet('org-1', {
          setId: 'set-1',
          posts: [post(own)],
        })
      ).posts[0].settings;

    expect(await settings('')).toEqual({});
    expect(await settings('', { url: '' })).toEqual({ url: '' });
    expect(await settings('https://example.com')).toEqual({
      url: 'https://example.com',
    });
  });

  it('keeps the tags and the short links of the request', async () => {
    expect(
      await setup(set).applySet('org-1', {
        setId: 'set-1',
        tags: [],
        shortLink: false,
        posts: [post()],
      })
    ).toMatchObject({ tags: [], shortLink: false });
  });

  it.each([
    ['another organization', 'org-2', 'set-1'],
    ['nobody', 'org-1', 'set-9'],
    ['no text', 'org-1', { not: null }],
  ])('does not find a set of %s', async (_name, org, setId) => {
    await expect(
      setup(set).applySet(org, { setId, posts: [post()] })
    ).rejects.toMatchObject({
      status: 404,
      response: { code: 'set_not_found' },
    });
  });

  it.each([set, '{}', 'not JSON'])(
    'refuses a channel the set does not have',
    async (content) => {
      await expect(
        setup(content).applySet('org-1', {
          setId: 'set-1',
          posts: [post({}, 'channel-9')],
        })
      ).rejects.toMatchObject({
        status: 400,
        response: { code: 'set_channel_not_found' },
      });
    }
  );
});
