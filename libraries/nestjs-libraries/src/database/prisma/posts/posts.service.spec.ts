import { HttpException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { PostsService } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.service';
import { UploadCaptionsDto } from '@gitroom/nestjs-libraries/dtos/posts/upload.captions.dto';
import {
  BadBody,
  RefreshToken,
} from '@gitroom/nestjs-libraries/integrations/social.abstract';

jest.mock('@gitroom/nestjs-libraries/upload/upload.factory', () => ({
  UploadFactory: { createStorage: () => ({}) },
}));
jest.mock('@gitroom/nestjs-libraries/integrations/integration.manager', () => ({
  IntegrationManager: class {},
}));
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/media/media.service',
  () => ({
    MediaService: class {},
  })
);
jest.mock(
  '@gitroom/backend/services/auth/permissions/permission.exception.class',
  () => ({
    AuthorizationActions: {},
    Sections: {},
    SubscriptionException: class {},
  }),
  { virtual: true }
);
jest.mock('isomorphic-dompurify', () => ({
  __esModule: true,
  default: { addHook: jest.fn(), sanitize: (value: string) => value },
}));

describe('PostsService.uploadCaptions', () => {
  const srt = '1\n00:00:00,000 --> 00:00:02,000\nMerhaba\n';

  const publishedVideo = (overrides: Record<string, any> = {}) => ({
    id: 'post-1',
    organizationId: 'org-1',
    integrationId: 'channel-1',
    state: 'PUBLISHED',
    releaseId: 'video-1',
    deletedAt: null as Date | null,
    image: JSON.stringify([{ id: 'm1', path: 'https://cdn.example/a.mp4' }]),
    integration: { id: 'channel-1', organizationId: 'org-1' },
    ...overrides,
  });

  const setup = (
    post: Record<string, any> | null,
    upload: jest.Mock = jest.fn().mockResolvedValue('uploaded')
  ) => {
    const repository = { getPostById: jest.fn().mockResolvedValue(post) };
    const integrationService = { uploadCaptions: upload };
    const service = new PostsService(
      repository as any,
      {} as any,
      integrationService as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any
    );
    return { service, repository, upload };
  };

  const refusal = async (promise: Promise<unknown>) => {
    const err: any = await promise.catch((e) => e);
    expect(err).toBeInstanceOf(HttpException);
    return { status: err.getStatus(), ...err.getResponse() };
  };

  it('uploads the captions of a published video with the channel of the post', async () => {
    const { service, repository, upload } = setup(publishedVideo());

    const result = await service.uploadCaptions('org-1', 'post-1', {
      captions: srt,
      language: 'tr_TR',
    });

    expect(result).toEqual({ result: 'uploaded' });
    expect(repository.getPostById).toHaveBeenCalledWith('post-1', 'org-1');
    expect(upload).toHaveBeenCalledWith(
      'channel-1',
      'video-1',
      { srt, language: 'tr_TR' },
      'org-1'
    );
  });

  it('says when the language already had captions', async () => {
    const { service } = setup(
      publishedVideo(),
      jest.fn().mockResolvedValue('exists')
    );

    expect(
      await service.uploadCaptions('org-1', 'post-1', {
        captions: srt,
        language: 'tr',
      })
    ).toEqual({ result: 'exists' });
  });

  it('refuses a post that is not in the organization', async () => {
    const { service, upload } = setup(null);

    expect(
      await refusal(
        service.uploadCaptions('org-2', 'post-1', {
          captions: srt,
          language: 'tr',
        })
      )
    ).toMatchObject({ status: 404, code: 'post_not_found' });
    expect(upload).not.toHaveBeenCalled();
  });

  it('refuses a deleted post', async () => {
    const { service, upload } = setup(
      publishedVideo({ deletedAt: new Date() })
    );

    expect(
      await refusal(
        service.uploadCaptions('org-1', 'post-1', {
          captions: srt,
          language: 'tr',
        })
      )
    ).toMatchObject({ status: 404, code: 'post_not_found' });
    expect(upload).not.toHaveBeenCalled();
  });

  it('refuses a post whose channel is in another organization', async () => {
    const { service, upload } = setup(
      publishedVideo({
        integration: { id: 'channel-1', organizationId: 'org-2' },
      })
    );

    expect(
      await refusal(
        service.uploadCaptions('org-1', 'post-1', {
          captions: srt,
          language: 'tr',
        })
      )
    ).toMatchObject({ status: 404, code: 'post_not_found' });
    expect(upload).not.toHaveBeenCalled();
  });

  it.each([
    ['not published yet', { state: 'QUEUE' }],
    ['that failed', { state: 'ERROR' }],
    ['without a platform id', { releaseId: null }],
    ['whose platform id is unknown', { releaseId: 'missing' }],
  ])('refuses a post %s', async (_, overrides) => {
    const { service, upload } = setup(publishedVideo(overrides));

    expect(
      await refusal(
        service.uploadCaptions('org-1', 'post-1', {
          captions: srt,
          language: 'tr',
        })
      )
    ).toMatchObject({ status: 400, code: 'captions_not_published' });
    expect(upload).not.toHaveBeenCalled();
  });

  it('refuses a post without a video', async () => {
    const { service, upload } = setup(
      publishedVideo({
        image: JSON.stringify([
          { id: 'm1', path: 'https://cdn.example/a.png' },
        ]),
      })
    );

    expect(
      await refusal(
        service.uploadCaptions('org-1', 'post-1', {
          captions: srt,
          language: 'tr',
        })
      )
    ).toMatchObject({ status: 400, code: 'captions_not_video' });
    expect(upload).not.toHaveBeenCalled();
  });

  it('passes on why the channel refused', async () => {
    const channelRefusal = new HttpException(
      { code: 'channel_unavailable', message: 'reconnect' },
      400
    );
    const { service } = setup(
      publishedVideo(),
      jest.fn().mockRejectedValue(channelRefusal)
    );

    await expect(
      service.uploadCaptions('org-1', 'post-1', {
        captions: srt,
        language: 'tr',
      })
    ).rejects.toBe(channelRefusal);
  });

  it('asks for a reconnect when the platform refuses the token', async () => {
    const { service } = setup(
      publishedVideo(),
      jest
        .fn()
        .mockRejectedValue(
          new RefreshToken('youtube', '{"error":{"code":401}}', 'request')
        )
    );

    expect(
      await refusal(
        service.uploadCaptions('org-1', 'post-1', {
          captions: srt,
          language: 'tr',
        })
      )
    ).toMatchObject({ status: 400, code: 'channel_unavailable' });
  });

  it('shows what the platform answered, never the request', async () => {
    const { service } = setup(
      publishedVideo(),
      jest.fn().mockRejectedValue(
        new BadBody(
          'facebook',
          JSON.stringify({
            error: { code: 100, message: '(#100) Invalid file' },
          }),
          'access_token=secret-token' as any,
          'Invalid file'
        )
      )
    );

    const answer = await refusal(
      service.uploadCaptions('org-1', 'post-1', {
        captions: srt,
        language: 'tr_TR',
      })
    );

    expect(answer).toMatchObject({
      status: 400,
      code: 'captions_refused',
      message: '(#100) Invalid file',
    });
    expect(JSON.stringify(answer)).not.toContain('secret-token');
  });
});

describe('PostsService.createPost with media deleted from the library', () => {
  const body = (image: { id: string; path: string }[]) =>
    ({
      type: 'schedule',
      shortLink: false,
      date: '2026-12-21T10:00:00',
      tags: [],
      posts: [
        {
          integration: { id: 'channel-1' },
          settings: { __type: 'youtube' },
          value: [{ id: '', content: 'Bölüm 12', image }],
        },
      ],
    } as any);

  const setup = (unavailable: string[], ...later: string[][]) => {
    let held = false;
    const saved: boolean[] = [];
    const createOrUpdatePost = jest.fn(async () => {
      saved.push(held);
      return { posts: [] };
    });
    const unavailableMedia = jest.fn().mockResolvedValue(unavailable);
    later.forEach((answer) => unavailableMedia.mockResolvedValueOnce(answer));
    const holdMediaCleanup = jest.fn(
      async (org: string, run: () => Promise<unknown>) => {
        held = true;
        try {
          return await run();
        } finally {
          held = false;
        }
      }
    );
    const service = new PostsService(
      { createOrUpdatePost } as any,
      { getSocialIntegration: () => ({}) } as any,
      {} as any,
      { unavailableMedia, holdMediaCleanup } as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any
    );
    return {
      service,
      createOrUpdatePost,
      unavailableMedia,
      holdMediaCleanup,
      saved,
    };
  };

  it('refuses a post with a file the media cleanup removed', async () => {
    const { service, createOrUpdatePost, unavailableMedia } = setup(['m-1']);

    const err: any = await service
      .createPost(
        'org-1',
        body([{ id: 'm-1', path: 'https://app.example/uploads/a.mp4' }]),
        'API' as any
      )
      .catch((e) => e);

    expect(unavailableMedia).toHaveBeenCalledWith(
      'org-1',
      ['m-1'],
      ['https://app.example/uploads/a.mp4']
    );
    expect(err).toBeInstanceOf(HttpException);
    expect(err.getStatus()).toBe(400);
    expect(err.getResponse()).toEqual(
      expect.objectContaining({ code: 'media_deleted' })
    );
    expect(createOrUpdatePost).not.toHaveBeenCalled();
  });

  it('saves a post whose files are all still there', async () => {
    const { service, createOrUpdatePost } = setup([]);

    await service.createPost(
      'org-1',
      body([{ id: 'm-1', path: 'https://app.example/uploads/a.mp4' }]),
      'API' as any
    );

    expect(createOrUpdatePost).toHaveBeenCalledTimes(1);
  });

  it('saves the post while the media cleanup of the organization waits', async () => {
    const { service, holdMediaCleanup, saved } = setup([]);

    await service.createPost(
      'org-1',
      body([{ id: 'm-1', path: 'https://app.example/uploads/a.mp4' }]),
      'API' as any
    );

    expect(holdMediaCleanup).toHaveBeenCalledWith(
      'org-1',
      expect.any(Function)
    );
    expect(saved).toEqual([true]);
  });

  it('refuses the post when the cleanup removed its file while it waited', async () => {
    const { service, createOrUpdatePost, unavailableMedia } = setup(
      ['m-1'],
      []
    );

    const err: any = await service
      .createPost(
        'org-1',
        body([{ id: 'm-1', path: 'https://app.example/uploads/a.mp4' }]),
        'API' as any
      )
      .catch((e) => e);

    expect(unavailableMedia).toHaveBeenCalledTimes(2);
    expect(err.getResponse()).toEqual(
      expect.objectContaining({ code: 'media_deleted' })
    );
    expect(createOrUpdatePost).not.toHaveBeenCalled();
  });
});

describe('UploadCaptionsDto', () => {
  const errorsOf = async (body: Record<string, unknown>) =>
    (await validate(plainToInstance(UploadCaptionsDto, body))).map(
      (e) => e.property
    );

  it('takes an SRT file with a language code or a locale', async () => {
    const captions = '1\n00:00:00,000 --> 00:00:02,000\nMerhaba\n';

    expect(await errorsOf({ captions, language: 'tr' })).toEqual([]);
    expect(await errorsOf({ captions, language: 'tr_TR' })).toEqual([]);
    expect(await errorsOf({ captions, language: 'tr-TR' })).toEqual([]);
  });

  it('refuses text without timings and an odd language', async () => {
    expect(await errorsOf({ captions: 'Merhaba', language: 'tr' })).toEqual([
      'captions',
    ]);
    expect(
      await errorsOf({
        captions: '00:00:00,000 --> 00:00:02,000',
        language: 'Türkçe',
      })
    ).toEqual(['language']);
  });

  it('takes the captions without a language', async () => {
    expect(
      await errorsOf({ captions: '00:00:00,000 --> 00:00:02,000' })
    ).toEqual([]);
  });
});

describe('PostsService.uploadCaptions language', () => {
  const srt = '1\n00:00:00,000 --> 00:00:02,000\nMerhaba\n';

  const setup = (settings: Record<string, unknown>) => {
    const post = {
      id: 'post-1',
      integrationId: 'channel-1',
      state: 'PUBLISHED',
      releaseId: 'video-1',
      deletedAt: null as Date | null,
      settings: JSON.stringify(settings),
      image: JSON.stringify([{ id: 'm1', path: 'https://cdn.example/a.mp4' }]),
      integration: {
        id: 'channel-1',
        organizationId: 'org-1',
        providerIdentifier: 'youtube',
      },
    };
    const upload = jest.fn().mockResolvedValue('uploaded');
    const getSocialIntegration = jest
      .fn()
      .mockReturnValue({ captionsLanguage: 'tr' });
    const service = new PostsService(
      { getPostById: jest.fn().mockResolvedValue(post) } as any,
      { getSocialIntegration } as any,
      { uploadCaptions: upload } as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any
    );
    return { service, upload, getSocialIntegration };
  };

  const languageOf = (upload: jest.Mock) => upload.mock.calls[0][2].language;

  it('uses the captions language of the post when none is given', async () => {
    const { service, upload } = setup({ captions_language: 'en' });

    await service.uploadCaptions('org-1', 'post-1', { captions: srt });

    expect(languageOf(upload)).toBe('en');
  });

  it('uses the language the channel takes first when the post has none', async () => {
    const { service, upload, getSocialIntegration } = setup({});

    await service.uploadCaptions('org-1', 'post-1', { captions: srt });

    expect(getSocialIntegration).toHaveBeenCalledWith('youtube');
    expect(languageOf(upload)).toBe('tr');
  });

  it('keeps the language it is given', async () => {
    const { service, upload } = setup({ captions_language: 'en' });

    await service.uploadCaptions('org-1', 'post-1', {
      captions: srt,
      language: 'de',
    });

    expect(languageOf(upload)).toBe('de');
  });
});

describe('PostsService.createPost taking files out of a post', () => {
  const file = (id: string) => ({
    id,
    path: `https://app.example/uploads/2026/12/20/${id}.mp4`,
  });
  const body = (
    value: { id: string; image: { id: string; path: string }[] }[]
  ) =>
    ({
      type: 'update',
      shortLink: false,
      date: '2026-12-21T10:00:00',
      tags: [],
      posts: [
        {
          integration: { id: 'channel-1' },
          settings: { __type: 'youtube' },
          value: value.map((one) => ({ ...one, content: 'Bölüm 12' })),
        },
      ],
    } as any);

  const setup = (stored: { id: string; image: string }[]) => {
    const repository = {
      countPostsOfOtherOrganizations: jest.fn().mockResolvedValue(0),
      postsImages: jest.fn().mockResolvedValue(stored),
      createOrUpdatePost: jest.fn().mockResolvedValue({
        posts: [{ id: 'post-1', content: 'Bölüm 12', state: 'QUEUE' }],
      }),
      getAnchoredCommentsForPost: jest.fn().mockResolvedValue([]),
    };
    const media = {
      unavailableMedia: jest.fn().mockResolvedValue([]),
      markDetached: jest.fn().mockResolvedValue(1),
      holdMediaCleanup: (org: string, run: () => Promise<unknown>) => run(),
    };
    const service = new PostsService(
      repository as any,
      { getSocialIntegration: () => ({}) } as any,
      {} as any,
      media as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any
    );
    return { service, repository, media };
  };

  it('marks the files an edit takes out of a post', async () => {
    const { service, repository, media } = setup([
      {
        id: 'post-1',
        image: JSON.stringify([file('old'), file('kept')]),
      },
    ]);

    await service.createPost(
      'org-1',
      body([{ id: 'post-1', image: [file('kept'), file('new')] }]),
      'API' as any
    );

    expect(repository.postsImages).toHaveBeenCalledWith('org-1', ['post-1']);
    expect(media.markDetached).toHaveBeenCalledWith(
      'org-1',
      ['old'],
      [file('old').path]
    );
  });

  it('marks a file a tool attached under its own id by its path', async () => {
    const { service, media } = setup([
      {
        id: 'post-1',
        image: JSON.stringify([{ id: 'x1Ab9', path: file('old').path }]),
      },
    ]);

    await service.createPost(
      'org-1',
      body([
        { id: 'post-1', image: [{ id: 'k7Lm2', path: file('new').path }] },
      ]),
      'API' as any
    );

    expect(media.markDetached).toHaveBeenCalledWith(
      'org-1',
      ['x1Ab9'],
      [file('old').path]
    );
  });

  it('marks no file a tool attached again under a new id', async () => {
    const { service, media } = setup([
      {
        id: 'post-1',
        image: JSON.stringify([{ id: 'x1Ab9', path: file('kept').path }]),
      },
    ]);

    await service.createPost(
      'org-1',
      body([
        { id: 'post-1', image: [{ id: 'q3Zt8', path: file('kept').path }] },
      ]),
      'API' as any
    );

    expect(media.markDetached).not.toHaveBeenCalled();
  });

  it('marks no file moved to another post of the thread or of a new post', async () => {
    const { service, repository, media } = setup([
      { id: 'post-1', image: JSON.stringify([file('moved')]) },
    ]);

    await service.createPost(
      'org-1',
      body([
        { id: 'post-1', image: [] },
        { id: 'post-2', image: [file('moved')] },
      ]),
      'API' as any
    );
    await service.createPost(
      'org-1',
      body([{ id: '', image: [file('new')] }]),
      'API' as any
    );

    expect(repository.postsImages).toHaveBeenCalledTimes(1);
    expect(media.markDetached).not.toHaveBeenCalled();
  });
});
