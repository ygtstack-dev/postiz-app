import { HttpException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { PostsRepository } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.repository';
import { PostsService } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.service';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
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

describe('PostsService putting a post back in the queue', () => {
  const file = { id: 'm-1', path: 'https://app.example/uploads/a.mp4' };

  const setup = (unavailable: string[], state = 'PUBLISHED') => {
    let held = false;
    const written: boolean[] = [];
    const root = {
      id: 'post-1',
      group: 'group-1',
      state,
      publishDate: new Date(Date.now() + 60 * 60 * 1000),
      image: '[]',
      settings: '{}',
      integration: { providerIdentifier: 'youtube' },
    };
    const repository = {
      getPostById: jest.fn().mockResolvedValue(root),
      getPostsByGroup: jest
        .fn()
        .mockResolvedValue([
          root,
          { ...root, id: 'comment-1', image: JSON.stringify([file]) },
        ]),
      changeState: jest.fn(async () => written.push(held)),
      changeDate: jest.fn(async () => written.push(held)),
    };
    const unavailableMedia = jest.fn().mockResolvedValue(unavailable);
    const service = new PostsService(
      repository as any,
      {} as any,
      {} as any,
      {
        unavailableMedia,
        holdMediaCleanup: async (_org: string, run: () => Promise<any>) => {
          held = true;
          try {
            return await run();
          } finally {
            held = false;
          }
        },
      } as any,
      ...(Array(7).fill({}) as [any, any, any, any, any, any, any])
    );
    const startWorkflow = jest
      .spyOn(service, 'startWorkflow')
      .mockResolvedValue(undefined as any);
    return { service, repository, unavailableMedia, startWorkflow, written };
  };

  const ways: [string, (service: PostsService) => Promise<unknown>][] = [
    [
      'a new date',
      (service) =>
        service.changeDate(
          'org-1',
          'post-1',
          '2030-01-01T00:00:00',
          'schedule'
        ),
    ],
    [
      'a new state',
      (service) => service.changePostStatus('org-1', 'post-1', 'schedule'),
    ],
  ];

  it.each(ways)(
    'refuses %s when a file of its thread was deleted',
    async (_name, run) => {
      const { service, repository, unavailableMedia, startWorkflow } = setup([
        'm-1',
      ]);

      const err: any = await run(service).catch((e) => e);

      expect(err.getResponse?.()).toMatchObject({ code: 'media_deleted' });
      expect(unavailableMedia).toHaveBeenCalledWith(
        'org-1',
        ['m-1'],
        [file.path]
      );
      expect(repository.changeDate).not.toHaveBeenCalled();
      expect(repository.changeState).not.toHaveBeenCalled();
      expect(startWorkflow).not.toHaveBeenCalled();
    }
  );

  it.each(ways)(
    'saves %s while the media cleanup waits',
    async (_name, run) => {
      const { service, written, startWorkflow } = setup([]);

      await run(service);

      expect(written).toEqual([true]);
      expect(startWorkflow).toHaveBeenCalledTimes(1);
    }
  );

  it('lets a post whose file was deleted become a draft', async () => {
    const { service, repository } = setup(['m-1'], 'QUEUE');

    await service.changePostStatus('org-1', 'post-1', 'draft');

    expect(repository.changeState).toHaveBeenCalledWith('post-1', 'DRAFT');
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

  it('refuses a file no workflow could carry', async () => {
    const captions = '00:00:00,000 --> 00:00:02,000'.padEnd(500_001);

    expect(await errorsOf({ captions })).toEqual(['captions']);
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

  const setup = (
    stored: { id: string; image: string; settings?: string; state?: string }[]
  ) => {
    const repository = {
      countPostsOfOtherOrganizations: jest.fn().mockResolvedValue(0),
      postsFiles: jest.fn().mockResolvedValue(stored),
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

    expect(repository.postsFiles).toHaveBeenCalledWith('org-1', ['post-1']);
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

    expect(repository.postsFiles).toHaveBeenCalledTimes(1);
    expect(media.markDetached).not.toHaveBeenCalled();
  });

  it('knows the covers of the files and of the settings', async () => {
    const video = (cover: string) => ({
      ...file('kept'),
      thumbnail: file(cover).path,
    });
    const { service, media } = setup([
      {
        id: 'post-1',
        image: JSON.stringify([video('old-cover')]),
        settings: JSON.stringify({ thumbnail: file('old-thumbnail') }),
      },
    ]);
    const request = body([{ id: 'post-1', image: [video('new-cover')] }]);
    request.posts[0].settings.thumbnail = file('new-thumbnail');

    await service.createPost('org-1', request, 'API' as any);

    expect(media.unavailableMedia).toHaveBeenCalledWith(
      'org-1',
      ['kept', 'new-thumbnail'],
      [file('kept').path, file('new-cover').path, file('new-thumbnail').path]
    );
    expect(media.markDetached).toHaveBeenCalledWith(
      'org-1',
      ['old-thumbnail'],
      [file('old-cover').path, file('old-thumbnail').path]
    );
  });

  it.each([
    ['PUBLISHED', ['new']],
    ['QUEUE', ['gone', 'new']],
  ])(
    'looks at the files an edit of a post in %s needs',
    async (state, looked) => {
      const { service, media } = setup([
        { id: 'post-1', image: JSON.stringify([file('gone')]), state },
      ]);

      await service.createPost(
        'org-1',
        body([{ id: 'post-1', image: [file('gone'), file('new')] }]),
        'API' as any
      );

      expect(media.unavailableMedia.mock.calls.map(([, ids]) => ids)).toEqual([
        looked,
        looked,
      ]);
    }
  );
});

describe('PostsService.failedPost', () => {
  const activityFailure = (
    cause: Record<string, any>,
    activityType = 'postSocialPending'
  ) => ({
    activityType,
    cause,
  });

  const setup = () => {
    const getFailedPostForWebhook = jest
      .fn()
      .mockResolvedValue({ id: 'post-1' });
    const service = new PostsService(
      { getFailedPostForWebhook } as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any
    );
    return { service, getFailedPostForWebhook };
  };

  it.each([
    [
      'a text the workflow ends with',
      'Could not publish after several attempts',
    ],
    ['a refusal of the platform', activityFailure({ type: 'bad_body' })],
    ['a channel to reconnect', activityFailure({ type: 'refresh_token' })],
    ['an unknown outcome', activityFailure({ timeoutType: 'START_TO_CLOSE' })],
    [
      'a last step that broke off, the platform already took the post',
      activityFailure({ type: 'Error' }, 'finalizePost'),
    ],
    [
      'a live post that could not be marked as published',
      activityFailure({ type: 'Error' }, 'updatePost'),
    ],
  ])('returns the post after %s', async (_name, err) => {
    const { service } = setup();
    expect(await service.failedPost('post-1', err)).toEqual({ id: 'post-1' });
  });

  it.each([
    ['an error the workflow tries again', activityFailure({ type: 'Error' })],
    [
      'a comment the workflow tries again',
      activityFailure({ type: 'Error' }, 'postComment'),
    ],
    ['an error without a cause', {}],
    ['no error', undefined],
  ])('returns nothing after %s', async (_name, err) => {
    const { service, getFailedPostForWebhook } = setup();
    expect(await service.failedPost('post-1', err)).toBeNull();
    expect(getFailedPostForWebhook).not.toHaveBeenCalled();
  });
});

describe('PostsService.checkUpcomingPosts', () => {
  const upcoming = (overrides: Record<string, any> = {}) => ({
    id: 'post-1',
    organizationId: 'org-1',
    content: 'Episode',
    publishDate: new Date('2026-12-22T18:00:00.000Z'),
    state: 'QUEUE',
    integration: { id: 'channel-1', name: 'My channel' },
    ...overrides,
  });

  const valid = {
    valid: true,
    settingsError: '',
    errors: true,
    emptyContent: false,
    tooLong: false,
  };

  const setup = (
    options: {
      posts?: ReturnType<typeof upcoming>[];
      channel?: string;
      validation?: Record<string, any>;
      sizes?: Record<string, number | undefined> | Error;
      settings?: object;
    } = {}
  ) => {
    const getUpcomingPosts = jest
      .fn()
      .mockResolvedValue(options.posts || [upcoming()]);
    const channelProblem = jest.fn().mockResolvedValue(options.channel);
    const inAppNotification = jest.fn().mockResolvedValue(undefined);
    const notify = jest.fn().mockResolvedValue(undefined);
    const atRisk = jest.fn().mockResolvedValue(undefined);
    const service = new PostsService(
      { getUpcomingPosts } as any,
      {} as any,
      { channelProblem } as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      { inAppNotification } as any,
      { notify } as any,
      {} as any,
      { atRisk } as any
    );
    jest.spyOn(service, 'getPostsRecursively').mockResolvedValue([
      {
        id: 'post-1',
        content: 'Episode',
        settings: JSON.stringify(options.settings || { title: 'Episode' }),
        image: JSON.stringify([
          { path: 'https://app/uploads/a.mp4', thumbnail: 'https://cdn/x.jpg' },
        ]),
      },
    ] as any);
    const validatePosts = jest
      .spyOn(service, 'validatePosts')
      .mockResolvedValue([{ ...valid, ...options.validation }] as any);
    (service as any).storage = {
      isStoredUrl: (url: string) => url.startsWith('https://app/uploads/'),
      fileSize: async (url: string) => {
        if (options.sizes instanceof Error) {
          throw options.sizes;
        }
        return options.sizes ? options.sizes[url] : 1024;
      },
    };
    return {
      service,
      getUpcomingPosts,
      channelProblem,
      inAppNotification,
      notify,
      validatePosts,
      atRisk,
    };
  };

  // the reported problems live in the Redis of the process
  afterEach(async () => {
    (ioRedis as any).data?.clear();
  });

  it('stays silent about a post that is ready', async () => {
    const { service, inAppNotification, notify } = setup();

    expect(await service.checkUpcomingPosts()).toBeNull();

    expect(inAppNotification).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });

  it('tells the organization and the webhooks about a refused channel', async () => {
    const { service, inAppNotification, notify } = setup({
      channel: 'the platform no longer accepts the channel',
    });

    await service.checkUpcomingPosts();

    expect(inAppNotification).toHaveBeenCalledTimes(1);
    const [org, , message, email, , type] = inAppNotification.mock.calls[0];
    expect([org, email, type]).toEqual(['org-1', true, 'fail']);
    expect(message).toContain('My channel');
    expect(message).toContain('2026-12-22 18:00 UTC');
    expect(message).toContain('the platform no longer accepts the channel');

    const [orgId, event, channel, , load] = notify.mock.calls[0];
    expect([orgId, event, channel]).toEqual([
      'org-1',
      'post.at_risk',
      'channel-1',
    ]);
    const [post] = await load();
    expect(post).toMatchObject({
      id: 'post-1',
      problems: ['the platform no longer accepts the channel'],
    });
    expect(post).not.toHaveProperty('organizationId');
  });

  it('tells about a channel that was removed', async () => {
    const { service, inAppNotification, validatePosts } = setup({
      channel: 'the channel is no longer connected',
    });
    validatePosts.mockRejectedValue(new Error('Integration not found'));

    await service.checkUpcomingPosts();

    expect(inAppNotification.mock.calls[0]?.[2]).toContain(
      'the channel is no longer connected'
    );
  });

  it('stays silent about files the storage could not look at', async () => {
    const { service, inAppNotification } = setup({
      sizes: new Error('timeout'),
    });

    await service.checkUpcomingPosts();

    expect(inAppNotification).not.toHaveBeenCalled();
  });

  it('names a cover of the settings that is gone', async () => {
    const { service, inAppNotification } = setup({
      settings: { thumbnail: { path: 'https://app/uploads/cover.jpg' } },
      sizes: { 'https://app/uploads/a.mp4': 1024 },
    });

    await service.checkUpcomingPosts();

    expect(inAppNotification.mock.calls[0]?.[2]).toContain(
      'the file cover.jpg is missing'
    );
  });

  it('names a file that is gone and what the provider refuses', async () => {
    const { service, inAppNotification } = setup({
      sizes: {},
      validation: { valid: false, settingsError: 'title is too long' },
    });

    await service.checkUpcomingPosts();

    const message = inAppNotification.mock.calls[0][2];
    expect(message).toContain('a.mp4');
    expect(message).toContain('title is too long');
    expect(message).not.toContain('x.jpg');
  });

  it('stays silent when the provider could not look at the files', async () => {
    const { service, inAppNotification, notify } = setup({
      validation: {
        errors: 'connect ECONNREFUSED 10.0.0.5:9000',
        checkFailed: true,
      },
    });

    await service.checkUpcomingPosts();

    expect(inAppNotification).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });

  it('reports a problem once until the problem or the date changes', async () => {
    const problem = { channel: 'the channel is disabled' };
    const first = setup(problem);
    await first.service.checkUpcomingPosts();
    await first.service.checkUpcomingPosts();
    expect(first.inAppNotification).toHaveBeenCalledTimes(1);

    const moved = setup({
      ...problem,
      posts: [upcoming({ publishDate: new Date('2026-12-22T20:00:00.000Z') })],
    });
    await moved.service.checkUpcomingPosts();
    expect(moved.inAppNotification).toHaveBeenCalledTimes(1);

    const other = setup({ channel: 'the channel has to be reconnected' });
    await other.service.checkUpcomingPosts();
    expect(other.inAppNotification).toHaveBeenCalledTimes(1);
  });

  // the chat keeps its own list of what it was told: a message it refused is
  // tried again an hour later
  it('names every post at risk to the chat, also one told before', async () => {
    const { service, atRisk, inAppNotification } = setup({
      channel: 'the channel is disabled',
      posts: [upcoming(), upcoming({ id: 'post-2' })],
    });

    await service.checkUpcomingPosts();
    await service.checkUpcomingPosts();

    expect(inAppNotification).toHaveBeenCalledTimes(1);
    expect(atRisk).toHaveBeenCalledTimes(2);
    for (const [posts] of atRisk.mock.calls) {
      expect(posts).toEqual([
        {
          id: 'post-1',
          organizationId: 'org-1',
          publishDate: upcoming().publishDate,
          problems: ['the channel is disabled'],
        },
        expect.objectContaining({ id: 'post-2' }),
      ]);
    }
  });

  it('asks the platform once for all the posts of a channel', async () => {
    const { service, channelProblem, inAppNotification } = setup({
      channel: 'the channel is disabled',
      posts: [upcoming(), upcoming({ id: 'post-2' })],
    });

    await service.checkUpcomingPosts();

    expect(channelProblem).toHaveBeenCalledTimes(1);
    expect(inAppNotification).toHaveBeenCalledTimes(1);
    expect(inAppNotification.mock.calls[0][2]).toContain('1 more');
  });

  it('goes on when one post cannot be checked', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const { service, validatePosts, notify } = setup({
      validation: { tooLong: true },
      posts: [upcoming(), upcoming({ id: 'post-2' })],
    });
    validatePosts.mockRejectedValueOnce(new Error('no answer'));

    await service.checkUpcomingPosts();

    expect(notify).toHaveBeenCalledTimes(1);
  });

  it('returns the cursor of the next page', async () => {
    const posts = Array.from({ length: 50 }, (_, i) =>
      upcoming({ id: `post-${i}` })
    );
    const { service, getUpcomingPosts } = setup({ posts });

    expect(await service.checkUpcomingPosts('post-x')).toBe('post-49');
    expect(getUpcomingPosts).toHaveBeenCalledWith(6, 50, 'post-x');
  });
});

describe('PostsService.getFailedPosts', () => {
  const at = (time: string) => new Date(`2026-12-24T${time}:00.000Z`);
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000);
  const failure = (cause: object, activityType = 'postSocialPending') =>
    JSON.stringify({ activityType, cause });

  const setup = (post: Record<string, any>) => {
    const getFailedPosts = jest.fn().mockResolvedValue([
      {
        id: 'post-1',
        publishDate: at('18:00'),
        publishedAt: null,
        updatedAt: at('18:05'),
        failedAt: ago(5),
        intervalInDays: null,
        releaseId: null,
        releaseURL: null,
        error: 'No Post',
        reason: null,
        ...post,
      },
    ]);
    const service = new PostsService(
      { getFailedPosts } as any,
      ...(Array(12).fill({}) as [any])
    );
    return { service, getFailedPosts };
  };

  it('asks for the posts of the organization', async () => {
    const failedAt = ago(5);
    const { service, getFailedPosts } = setup({ reason: 'Too long', failedAt });
    const filter = { updatedAt: { gte: at('17:00') } };

    expect(await service.getFailedPosts('org-1', filter)).toEqual([
      {
        id: 'post-1',
        failedAt,
        reason: 'Too long',
        code: undefined,
        online: false,
      },
    ]);
    expect(getFailedPosts).toHaveBeenCalledWith('org-1', filter);
  });

  it.each([
    ['a refusal', failure({ type: 'bad_body' }), 1],
    ['a timeout', failure({ timeoutType: 'START_TO_CLOSE' }), 1],
    ['a text of the workflow', 'Channel disabled', 1],
    ['no stored error', null, 1],
    ['an error the workflow tries again after', failure({ type: 'Error' }), 0],
    [
      'a timeout the workflows up to 1.0.5 try again after',
      failure({ timeoutType: 'START_TO_CLOSE' }, 'postSocial'),
      0,
    ],
  ])(
    'knows whether the publish is over after %s',
    async (_name, error, count) => {
      const { service } = setup({ error });
      expect(await service.getFailedPosts('org-1', {})).toHaveLength(count);
    }
  );

  // the workflows up to 1.1.0 store nothing when their last try failed
  it.each([
    ['an unknown error', failure({ type: 'Error' })],
    ['an error that says nothing', 'null'],
    [
      'a timeout of an old workflow',
      failure({ timeoutType: 'START_TO_CLOSE' }, 'postSocial'),
    ],
  ])('takes %s for the last one after an hour', async (_name, error) => {
    const tried = setup({ error, failedAt: ago(59) });
    expect(await tried.service.getFailedPosts('org-1', {})).toEqual([]);

    const over = setup({ error, failedAt: ago(61) });
    expect(await over.service.getFailedPosts('org-1', {})).toMatchObject([
      { id: 'post-1', code: 'unconfirmed' },
    ]);
  });

  // a try of a comment can come hours after the one before, and one that works
  // does not take the error off the post
  it('never takes a try of a comment for the last one', async () => {
    const { service } = setup({
      error: failure({ type: 'Error' }, 'postComment'),
      failedAt: ago(300),
    });
    expect(await service.getFailedPosts('org-1', {})).toEqual([]);

    const over = setup({
      error: 'Could not publish after several attempts',
      releaseId: 'video-1',
      publishedAt: at('18:01'),
    });
    expect(await over.service.getFailedPosts('org-1', {})).toMatchObject([
      { id: 'post-1', online: true, code: 'unconfirmed' },
    ]);
  });

  it.each([
    ['Refresh channel needed', 'reconnect'],
    [failure({ type: 'refresh_token' }), 'reconnect'],
    ['Channel disabled', 'disabled'],
    ['Could not confirm the post status', 'unconfirmed'],
    ['Could not publish after several attempts', 'unconfirmed'],
    [failure({ timeoutType: 'HEARTBEAT' }), 'unconfirmed'],
    [failure({ type: 'bad_body' }), undefined],
    [failure({ type: 'bad_body', details: [{ json: '{}' }] }), undefined],
    [
      failure({ type: 'bad_body', details: [{ unconfirmed: true }] }),
      'unconfirmed',
    ],
    // the platform had the post already when it refused the channel
    [failure({ type: 'refresh_token' }, 'checkPostStatus'), 'unconfirmed'],
    [failure({ type: 'Error' }, 'finalizePost'), 'unconfirmed'],
    [failure({ type: 'Error' }, 'updatePost'), 'unconfirmed'],
    ['No Post', undefined],
  ])('names what %s means', async (error, code) => {
    const { service } = setup({ error });
    expect((await service.getFailedPosts('org-1', {}))[0].code).toBe(code);
  });

  it.each([
    ['nothing went online', {}, false],
    [
      'it went online and something after it failed',
      { releaseURL: 'https://p/1', publishedAt: at('18:01') },
      true,
    ],
    [
      'the platform had it before the publish failed',
      { releaseURL: 'https://p/1' },
      true,
    ],
    [
      'the platform gave no address',
      { releaseId: '1', releaseURL: '', publishedAt: at('18:01') },
      true,
    ],
    [
      'the address is of the publication before it was planned again',
      { releaseURL: 'https://p/1', publishedAt: at('09:00') },
      false,
    ],
    [
      'a repeating post failed this time',
      {
        releaseURL: 'https://p/1',
        publishDate: new Date('2026-12-10T18:00:00.000Z'),
        publishedAt: new Date('2026-12-17T18:01:00.000Z'),
        intervalInDays: 7,
      },
      false,
    ],
    [
      'a repeating post went online this time',
      {
        releaseURL: 'https://p/1',
        publishDate: new Date('2026-12-10T18:00:00.000Z'),
        publishedAt: at('18:01'),
        intervalInDays: 7,
      },
      true,
    ],
  ])('knows whether it is online when %s', async (_name, post, online) => {
    const { service } = setup(post);
    expect((await service.getFailedPosts('org-1', {}))[0].online).toBe(online);
  });
});

describe('PostsRepository.getFailedPosts', () => {
  it('knows when a post failed, not when it was edited', async () => {
    const edited = new Date('2026-12-24T18:00:00.000Z');
    const failed = new Date('2026-12-01T18:00:00.000Z');
    const findMany = jest.fn().mockResolvedValue(
      ['1', '2'].map((id) => ({
        id,
        updatedAt: edited,
        error: 'Channel disabled',
        integration: { name: 'Merak Mo', providerIdentifier: 'video' },
      }))
    );
    const groupBy = jest
      .fn()
      .mockResolvedValue([{ postId: '1', _max: { createdAt: failed } }]);
    const repository = new PostsRepository(
      { model: { post: { findMany } } } as any,
      ...(Array(4).fill({}) as [any, any, any, any]),
      { model: { errors: { groupBy } } } as any,
      {} as any
    );

    expect(await repository.getFailedPosts('org-1', {})).toMatchObject([
      { id: '1', failedAt: failed },
      // no error of it is stored
      { id: '2', failedAt: edited },
    ]);
    expect(groupBy.mock.calls[0][0].where).toEqual({
      organizationId: 'org-1',
      postId: { in: ['1', '2'] },
    });

    findMany.mockResolvedValue([]);
    expect(await repository.getFailedPosts('org-1', {})).toEqual([]);
    expect(groupBy).toHaveBeenCalledTimes(1);
  });
});

describe('PostsService.validatePosts', () => {
  it.each([
    [async () => 'Only one video', 'Only one video', false],
    [async () => Promise.reject(new Error('timeout')), 'timeout', true],
    [async () => true, true, false],
  ])(
    'tells a refusal from a check that broke off',
    async (checkValidity, errors, checkFailed) => {
      const service = new PostsService(
        {} as any,
        {
          getSocialIntegration: () => ({ checkValidity, maxLength: () => 100 }),
        } as any,
        {
          getIntegrationById: async () => ({
            id: 'channel-1',
            providerIdentifier: 'tiktok',
          }),
        } as any,
        ...(Array(8).fill({}) as [any, any, any, any, any, any, any, any])
      );

      const [result] = await service.validatePosts('org-1', [
        { integration: { id: 'channel-1' }, value: [{ content: 'Episode' }] },
      ]);

      expect(result).toMatchObject({ errors, checkFailed });
    }
  );
});

describe('PostsService.createPostOnce', () => {
  const HOUR = 60 * 60 * 1000;
  const request = {
    type: 'schedule',
    posts: [{ integration: { id: 'channel-1' }, value: ['a'] }],
  };
  const created = [{ postId: 'post-1', integration: 'channel-1' }];
  type Row = {
    id: string;
    organizationId: string;
    batchId: string;
    integrationId: string;
    parentPostId: string | null;
    group: string;
    state: string;
    deletedAt: Date | null;
    createdAt: Date;
    integration: { providerIdentifier: string };
    _count: { tags: number };
  };

  // the posts a request saves, and the repository that looks for them again
  const setup = (tagNames: string[] = []) => {
    const values = (ioRedis as any).data as Map<string, string>;
    const rows: Row[] = [];
    const service = new PostsService(
      new PostsRepository(
        {
          model: {
            post: {
              findMany: async ({ where }: any) =>
                rows.filter(
                  (row) =>
                    row.organizationId === where.organizationId &&
                    where.batchId.in.includes(row.batchId) &&
                    (!where.createdAt || row.createdAt >= where.createdAt.gte)
                ),
            },
          },
        } as any,
        {} as any,
        {} as any,
        {
          model: {
            tags: { findMany: async () => tagNames.map((name) => ({ name })) },
          },
        } as any,
        {} as any,
        {} as any,
        {} as any
      ),
      ...(Array(10).fill({}) as [
        any,
        any,
        any,
        any,
        any,
        any,
        any,
        any,
        any,
        any
      ])
    );
    const ensureWorkflow = jest
      .spyOn(service, 'ensureWorkflow')
      .mockResolvedValue(undefined);
    const create = (org = 'org-1', saved: Partial<Row>[] = [{}], err?: Error) =>
      jest.fn(async (batch: string) => {
        saved.forEach((row, index) =>
          rows.push({
            id: `post-${index + 1}`,
            organizationId: org,
            batchId: batch,
            integrationId: 'channel-1',
            parentPostId: null,
            group: 'group-1',
            state: 'QUEUE',
            deletedAt: null,
            createdAt: new Date(),
            integration: { providerIdentifier: 'youtube' },
            _count: { tags: 0 },
            ...row,
          })
        );
        if (err) {
          throw err;
        }
        return created;
      });
    return { service, create, values, ensureWorkflow, rows };
  };

  const refusal = async (promise: Promise<unknown>) => {
    const err: any = await promise.catch((e) => e);
    expect(err).toBeInstanceOf(HttpException);
    return { status: err.getStatus(), code: err.getResponse().code };
  };

  afterEach(() => {
    (ioRedis as any).data.clear();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('leaves the key to the request that took it over', async () => {
    const { service, values } = setup();
    let fail: (err: Error) => void = () => undefined;
    const first = service.createPostOnce(
      'org-1',
      'key-1',
      request,
      () => new Promise((_, reject) => (fail = reject))
    );
    await new Promise((resolve) => setImmediate(resolve));
    const [key] = [...values.keys()];
    values.set(key, JSON.stringify({ fingerprint: 'x', token: 'another' }));

    fail(new Error('too late'));

    await expect(first).rejects.toThrow('too late');
    expect(values.has(key)).toBe(true);
  });

  it.each([
    ['the group of a post', { group: 'group-1' }],
    ['the id of a post', { value: [{ id: 'post-1', content: 'a' }] }],
  ])('refuses to protect a request with %s', async (_name, change) => {
    const { service, create, values } = setup();
    const run = create();

    expect(
      await refusal(
        service.createPostOnce(
          'org-1',
          'k',
          { ...request, posts: [{ ...request.posts[0], ...change }] },
          run
        )
      )
    ).toEqual({ status: 400, code: 'idempotency_new_posts_only' });
    expect(run).not.toHaveBeenCalled();
    expect(values.size).toBe(0);
  });

  it('answers a repeated request with the posts of the first one', async () => {
    const { service, create } = setup();
    const run = create();

    expect(await service.createPostOnce('org-1', 'k', request, run)).toEqual({
      posts: created,
      replayed: false,
    });
    expect(await service.createPostOnce('org-1', 'k', request, run)).toEqual({
      posts: created,
      replayed: true,
    });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('creates once when the same request arrives twice at the same time', async () => {
    const { service, create } = setup();
    const run = create();

    const [first, second] = await Promise.allSettled([
      service.createPostOnce('org-1', 'k', request, run),
      service.createPostOnce('org-1', 'k', request, run),
    ]);

    expect(run).toHaveBeenCalledTimes(1);
    expect(first.status).toBe('fulfilled');
    expect((second as PromiseRejectedResult).reason.getResponse().code).toBe(
      'idempotency_in_progress'
    );
  });

  it('refuses the key for another request', async () => {
    const { service, create } = setup();
    await service.createPostOnce('org-1', 'k', request, create());
    const other = create();

    expect(
      await refusal(
        service.createPostOnce('org-1', 'k', { ...request, type: 'now' }, other)
      )
    ).toEqual({ status: 422, code: 'idempotency_mismatch' });
    expect(other).not.toHaveBeenCalled();
  });

  it('keeps the keys of two organizations apart', async () => {
    const { service, create } = setup();
    await service.createPostOnce('org-1', 'k', request, create());
    const other = create('org-2');

    const { replayed } = await service.createPostOnce(
      'org-2',
      'k',
      request,
      other
    );

    expect(replayed).toBe(false);
    expect(other).toHaveBeenCalledTimes(1);
  });

  it('runs again after a request that was refused before anything was saved', async () => {
    const { service, create } = setup();
    const refused = jest.fn().mockRejectedValue(new Error('not valid'));

    await expect(
      service.createPostOnce('org-1', 'k', request, refused)
    ).rejects.toThrow('not valid');
    const run = create();
    await service.createPostOnce('org-1', 'k', request, run);

    expect(run).toHaveBeenCalledTimes(1);
  });

  it('finds the saved posts after an answer that was lost', async () => {
    const { service, create, values, ensureWorkflow } = setup();
    await service.createPostOnce('org-1', 'k', request, create());
    values.clear();
    const again = create();

    expect(await service.createPostOnce('org-1', 'k', request, again)).toEqual({
      posts: created,
      replayed: true,
    });
    expect(again).not.toHaveBeenCalled();
    // the server may have stopped before it started the publish
    expect(ensureWorkflow).toHaveBeenCalledWith('youtube', 'post-1', 'org-1');
  });

  it('starts no publish for a saved post that waits for none', async () => {
    const { service, create, values, ensureWorkflow } = setup();
    await service.createPostOnce(
      'org-1',
      'k',
      request,
      create('org-1', [{ state: 'PUBLISHED' }])
    );
    values.clear();

    await service.createPostOnce('org-1', 'k', request, create());

    expect(ensureWorkflow).not.toHaveBeenCalled();
  });

  it('gives the posts of a key that is used again later a batch of their own', async () => {
    const { service, create, values } = setup();
    const first = create();
    await service.createPostOnce('org-1', 'k', request, first);
    values.clear();
    jest.useFakeTimers({ now: Date.now() + 25 * HOUR });
    const second = create();

    await service.createPostOnce('org-1', 'k', request, second);
    values.clear();
    jest.setSystemTime(Date.now() + 23 * HOUR);
    const third = create();

    expect(
      await service.createPostOnce('org-1', 'k', request, third)
    ).toMatchObject({ replayed: true });
    expect(second).toHaveBeenCalledTimes(1);
    expect(second.mock.calls[0][0]).not.toBe(first.mock.calls[0][0]);
    expect(third).not.toHaveBeenCalled();
  });

  const channel = request.posts[0];
  it.each([
    ['channels', { ...request, posts: [channel, channel] }],
    [
      'comments',
      { ...request, posts: [{ ...channel, value: ['a', 'b', 'c'] }] },
    ],
    ['tags', { ...request, tags: [{ value: 'a', label: 'a' }] }],
  ])(
    'does not guess after a request that saved only some of its %s',
    async (_name, body) => {
      const { service, create, ensureWorkflow } = setup(['a']);
      await expect(
        service.createPostOnce(
          'org-1',
          'k',
          body,
          create('org-1', [{}], new Error('stopped'))
        )
      ).rejects.toThrow('stopped');
      const again = create();

      expect(
        await refusal(service.createPostOnce('org-1', 'k', body, again))
      ).toEqual({ status: 409, code: 'idempotency_outcome_unknown' });
      expect(again).not.toHaveBeenCalled();
      expect(ensureWorkflow).not.toHaveBeenCalled();
    }
  );

  const other = { integration: { id: 'channel-2' }, value: ['b'] };
  const thread = [
    {},
    { id: 'comment', parentPostId: 'post-1' },
    { id: 'post-2', integrationId: 'channel-2', group: 'group-2' },
  ];
  // an edit in the calendar gives the post a new group and takes the removed
  // comment out of the thread
  const edited = [
    { group: 'group-3' },
    { id: 'comment', deletedAt: new Date() },
    thread[2],
  ];
  it.each([
    ['with a comment', thread],
    ['whose comment was removed since', edited],
    [
      'that was deleted since',
      [
        { deletedAt: new Date() },
        { ...thread[1], deletedAt: new Date() },
        thread[2],
      ],
    ],
  ])('finds a post %s after an answer that was lost', async (_name, saved) => {
    const { service, create, values } = setup();
    const body = {
      ...request,
      posts: [{ ...channel, value: ['a', 'comment'] }, other],
    };
    await service.createPostOnce('org-1', 'k', body, create('org-1', saved));
    values.clear();
    const again = create();

    expect(await service.createPostOnce('org-1', 'k', body, again)).toEqual({
      posts: [
        { postId: 'post-1', integration: 'channel-1' },
        { postId: 'post-2', integration: 'channel-2' },
      ],
      replayed: true,
    });
    expect(again).not.toHaveBeenCalled();
  });

  it.each([
    [
      'got a comment since',
      [{}, { id: 'added', parentPostId: 'post-1' }],
      [channel],
    ],
    [
      'lost its first post since',
      [
        { id: 'removed', deletedAt: new Date() },
        { id: 'post-1' },
        { id: 'post-2', integrationId: 'channel-2' },
      ],
      [{ ...channel, value: ['a', 'b'] }, other],
    ],
    [
      'is between two of another channel',
      [
        { id: 'post-1', createdAt: new Date(Date.now() - 3000) },
        {
          id: 'post-2',
          integrationId: 'channel-2',
          createdAt: new Date(Date.now() - 2000),
        },
        { id: 'post-3', createdAt: new Date(Date.now() - 1000) },
      ],
      [channel, other, channel],
    ],
  ])('finds the posts when one %s', async (_name, saved, posts) => {
    const { service, create, values } = setup();
    const body = { ...request, posts };
    await service.createPostOnce('org-1', 'k', body, create('org-1', saved));
    values.clear();

    const again = await service.createPostOnce('org-1', 'k', body, create());

    expect(again.replayed).toBe(true);
    expect(again.posts.map(({ postId }) => postId)).toEqual(
      posts.map((_, index) => `post-${index + 1}`)
    );
  });

  it('misses the second post of a channel whose first one got a comment', async () => {
    const { service, create, values } = setup();
    const body = { ...request, posts: [channel, channel] };
    await service.createPostOnce(
      'org-1',
      'k',
      body,
      create('org-1', [{}, { id: 'added', parentPostId: 'post-1' }])
    );
    values.clear();

    expect(
      await refusal(service.createPostOnce('org-1', 'k', body, create()))
    ).toEqual({ status: 409, code: 'idempotency_outcome_unknown' });
  });

  it('ignores comments added later to the post of a key that ran out', async () => {
    const { service, create, values, rows } = setup();
    await service.createPostOnce('org-1', 'k', request, create());
    values.clear();
    jest.useFakeTimers({ now: Date.now() + 24 * HOUR + 60000 });
    for (const id of ['added', 'added-2']) {
      rows.push({
        ...rows[0],
        id,
        parentPostId: 'post-1',
        createdAt: new Date(Date.now() - 19 * HOUR),
      });
    }
    const next = create();

    expect(
      await service.createPostOnce('org-1', 'k', request, next)
    ).toMatchObject({ replayed: false });
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('misses the tags of the set a request was made with', async () => {
    const { service, create, values } = setup(['a']);
    const body = { ...request, tags: null as any, setId: 'set-1' };
    await service.createPostOnce('org-1', 'k', body, create());
    values.clear();
    const repeat = (tags: { label: string }[]) =>
      service.createPostOnce('org-1', 'k', body, create(), async () => tags);

    expect(await refusal(repeat([{ label: 'a' }]))).toEqual({
      status: 409,
      code: 'idempotency_outcome_unknown',
    });
    expect(await repeat([])).toMatchObject({ replayed: true });
  });

  it('does not miss a tag the organization does not have', async () => {
    const { service, create, values } = setup(['another']);
    const body = { ...request, tags: [{ value: 'a', label: 'a' }] };
    await service.createPostOnce('org-1', 'k', body, create());
    values.clear();

    expect(
      await service.createPostOnce('org-1', 'k', body, create())
    ).toMatchObject({ replayed: true });
  });

  it('refuses the key for other channels also after its answer was lost', async () => {
    const { service, create, values } = setup();
    await service.createPostOnce('org-1', 'k', request, create());
    values.clear();

    expect(
      await refusal(
        service.createPostOnce(
          'org-1',
          'k',
          {
            ...request,
            posts: [{ integration: { id: 'channel-2' }, value: ['a'] }],
          },
          create()
        )
      )
    ).toEqual({ status: 422, code: 'idempotency_mismatch' });
  });

  it.each(['', 'a b', 'ş', 'x'.repeat(256)])(
    'refuses the key %j',
    async (key) => {
      const { service, create } = setup();
      expect(
        await refusal(service.createPostOnce('org-1', key, request, create()))
      ).toEqual({ status: 400, code: 'idempotency_key_invalid' });
    }
  );
});

describe('PostsService.updatePostDate', () => {
  const future = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

  const setup = (post: Record<string, any> | null) => {
    const getPostById = jest.fn().mockResolvedValue(
      post && {
        id: 'post-1',
        state: 'QUEUE',
        publishDate: new Date(Date.now() + 60 * 60 * 1000),
        deletedAt: null,
        parentPostId: null,
        integration: { providerIdentifier: 'youtube', token: 'secret' },
        ...post,
      }
    );
    const changeDate = jest.fn(async (_org, id, date) => ({
      id,
      publishDate: new Date(date),
      content: 'whole row',
    }));
    const service = new PostsService(
      { getPostById, changeDate } as any,
      ...(Array(10).fill({}) as [
        any,
        any,
        any,
        any,
        any,
        any,
        any,
        any,
        any,
        any
      ])
    );
    const startWorkflow = jest
      .spyOn(service, 'startWorkflow')
      .mockResolvedValue(undefined as any);
    const publishRun = jest
      .spyOn(service, 'publishRun')
      .mockResolvedValue('run-2')
      .mockResolvedValueOnce('run-1');
    return {
      service,
      getPostById,
      changeDate,
      startWorkflow,
      publishRun,
    };
  };

  it('moves a queued post and answers only with its id and date', async () => {
    const { service, getPostById, startWorkflow } = setup({});

    expect(await service.updatePostDate('org-1', 'post-1', future)).toEqual({
      postId: 'post-1',
      publishDate: future.slice(0, 19),
    });
    expect(getPostById).toHaveBeenCalledWith('post-1', 'org-1');
    expect(startWorkflow).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['nothing waits for the new date', undefined],
    ['the old date is still waited for', 'run-1'],
  ])('keeps the old date when %s', async (_name, run) => {
    const publishDate = new Date(Date.now() + 60 * 60 * 1000);
    const { service, publishRun, changeDate } = setup({ publishDate });
    publishRun.mockResolvedValue(run);

    const err: any = await service
      .updatePostDate('org-1', 'post-1', future)
      .catch((e) => e);

    expect(err.getStatus()).toBe(503);
    expect(err.getResponse().code).toBe('post_not_scheduled');
    // so that a request sent again is refused once the old date is there
    expect(changeDate.mock.calls.at(-1)).toEqual([
      'org-1',
      'post-1',
      publishDate.toISOString(),
      false,
      'update',
    ]);
  });

  it('leaves a draft a draft', async () => {
    const { service, changeDate, startWorkflow } = setup({ state: 'DRAFT' });

    await service.updatePostDate('org-1', 'post-1', future);

    // the date goes in with "draft" set
    expect(changeDate.mock.calls).toEqual([
      ['org-1', 'post-1', future, true, 'update'],
    ]);
    expect(startWorkflow).not.toHaveBeenCalled();
  });

  it.each([
    ['2099-07-01T21:00:00', 'Europe/Istanbul', '2099-07-01T18:00:00.000Z'],
    ['2099-07-01 21:00', 'America/New_York', '2099-07-02T01:00:00.000Z'],
    ['2099-12-01', 'America/New_York', '2099-12-01T05:00:00.000Z'],
    ['2099-07-01T21:00:00', undefined, '2099-07-01T21:00:00.000Z'],
    ['2099-07-01T21:00:00+03:00', undefined, '2099-07-01T18:00:00.000Z'],
  ])('reads %s in the time zone %s', async (date, timezone, utc) => {
    const { service, changeDate } = setup({});

    await service.updatePostDate('org-1', 'post-1', date, timezone);

    expect(changeDate.mock.calls[0][2]).toBe(utc);
  });

  it.each([
    ['tomorrow', undefined],
    ['2099-07-01T21:00:00Z', 'Europe/Istanbul'],
    ['2099-07-01T21:00:00', 'Mars/Olympus'],
  ])('refuses the date %s in the time zone %s', async (date, timezone) => {
    const { service, changeDate } = setup({});

    const err: any = await service
      .updatePostDate('org-1', 'post-1', date, timezone)
      .catch((e) => e);

    expect(err.getStatus()).toBe(400);
    expect(err.getResponse().code).toBe('invalid_date');
    expect(changeDate).not.toHaveBeenCalled();
  });

  it.each([
    ['another organization has', null, future, 404, 'post_not_found'],
    ['was deleted', { deletedAt: new Date() }, future, 404, 'post_not_found'],
    ['is a comment', { parentPostId: 'post-0' }, future, 404, 'post_not_found'],
    ['is published', { state: 'PUBLISHED' }, future, 409, 'post_not_movable'],
    ['failed', { state: 'ERROR' }, future, 409, 'post_not_movable'],
    [
      'is being published',
      { publishDate: new Date(Date.now() - 5 * 60 * 1000) },
      future,
      409,
      'post_not_movable',
    ],
    [
      'goes out in less than a minute',
      { publishDate: new Date(Date.now() + 30 * 1000) },
      future,
      409,
      'post_not_movable',
    ],
    ['gets a past date', {}, '2020-01-01T00:00:00Z', 400, 'date_in_past'],
  ])('refuses a post that %s', async (_name, post, date, status, code) => {
    const { service, changeDate } = setup(post);

    const err: any = await service
      .updatePostDate('org-1', 'post-1', date)
      .catch((e) => e);

    expect(err.getStatus()).toBe(status);
    expect(err.getResponse().code).toBe(code);
    expect(changeDate).not.toHaveBeenCalled();
  });
});

describe('PostsService.checkPostAnalytics in the background', () => {
  afterEach(() => (ioRedis as any).data.clear());

  it('reads the numbers of this moment, not the ones kept for the dashboard', async () => {
    const views = (total: string) => [
      { label: 'Views', data: [{ total, date: '2026-12-22' }] },
    ];
    const integration = {
      id: 'channel-1',
      token: 'token',
      providerIdentifier: 'youtube',
      tokenExpiration: new Date(Date.now() + 60 * 60 * 1000),
    };
    const service = new PostsService(
      {
        getPostById: jest
          .fn()
          .mockResolvedValue({ id: 'post-1', releaseId: 'v1', integration }),
      } as any,
      {
        getSocialIntegration: () => ({
          postAnalytics: jest.fn().mockResolvedValue(views('9')),
        }),
      } as any,
      { withPeriodTotals: (list: any) => list } as any,
      ...(Array(8).fill({}) as [any, any, any, any, any, any, any, any])
    );
    await ioRedis.set(
      'integration:org-1:post-1:30',
      JSON.stringify(views('5'))
    );

    const read = (quiet: boolean) =>
      service.checkPostAnalytics('org-1', 'post-1', 30, false, quiet);
    expect(await read(false)).toEqual(views('5'));
    expect(await read(true)).toEqual(views('9'));
  });

  it('asks for a token without marking the channel when it gets none', async () => {
    const refresh = jest.fn().mockResolvedValue(false);
    const integration = {
      id: 'channel-1',
      providerIdentifier: 'youtube',
      tokenExpiration: new Date(0),
    };
    const service = new PostsService(
      {
        getPostById: jest
          .fn()
          .mockResolvedValue({ id: 'post-1', releaseId: 'v1', integration }),
      } as any,
      { getSocialIntegration: () => ({ postAnalytics: jest.fn() }) } as any,
      ...(Array(5).fill({}) as [any, any, any, any, any]),
      { refresh } as any,
      ...(Array(3).fill({}) as [any, any, any])
    );

    await service.checkPostAnalytics('org-1', 'post-1', 30, false, true);
    expect(refresh).toHaveBeenLastCalledWith(integration, '', true);

    await service.checkPostAnalytics('org-1', 'post-1', 30);
    expect(refresh).toHaveBeenLastCalledWith(integration, '', false);
  });
});

describe('PostsService.delayedPostAnalytics', () => {
  const setup = (post: Record<string, any> = {}, late?: jest.Mock) => {
    const integration = {
      id: 'channel-1',
      token: 'token',
      providerIdentifier: 'youtube',
      tokenExpiration: new Date(Date.now() + 60 * 60 * 1000),
      ...post.integration,
    };
    const refresh = jest.fn().mockResolvedValue({ accessToken: 'new-token' });
    const delayedPostAnalytics =
      late || jest.fn().mockResolvedValue({ metrics: [], missing: false });
    const service = new PostsService(
      {
        getPostById: jest.fn().mockResolvedValue({
          id: 'post-1',
          releaseId: 'video-1',
          publishDate: new Date('2026-12-01T10:00:00Z'),
          publishedAt: new Date('2026-12-01T10:20:00Z'),
          ...post,
          integration,
        }),
      } as any,
      { getSocialIntegration: () => ({ delayedPostAnalytics }) } as any,
      { withPeriodTotals: (metrics: any) => metrics } as any,
      ...(Array(4).fill({}) as [any, any, any, any]),
      { refresh } as any,
      ...(Array(3).fill({}) as [any, any, any])
    );
    return { service, refresh, delayedPostAnalytics, integration };
  };

  it('asks for the period from the publication to the age', async () => {
    const { service, delayedPostAnalytics, integration } = setup();

    expect(await service.delayedPostAnalytics('org-1', 'post-1', 24)).toEqual({
      metrics: [],
      missing: false,
    });
    expect(delayedPostAnalytics).toHaveBeenCalledWith(
      'token',
      'video-1',
      new Date('2026-12-01T10:20:00Z'),
      new Date('2026-12-02T10:20:00Z'),
      integration
    );
  });

  it('tries once more with a new token', async () => {
    const late = jest
      .fn()
      .mockRejectedValueOnce(new RefreshToken('youtube', '{}', '{}'))
      .mockResolvedValue({ metrics: [], missing: false });
    const { service, refresh } = setup({}, late);

    await service.delayedPostAnalytics('org-1', 'post-1', 24);

    // in the background: a failed refresh leaves the channel as it is
    expect(refresh).toHaveBeenCalledWith(expect.anything(), '', true);
    expect(late.mock.calls.map(([token]) => token)).toEqual([
      'token',
      'new-token',
    ]);
  });

  it.each([
    ['that was not published', { releaseId: null }],
    ['whose id is not known', { releaseId: 'missing' }],
    ['of a deleted channel', { integration: { deletedAt: new Date() } }],
  ])('does not ask for a post %s', async (_case, post) => {
    const { service, delayedPostAnalytics } = setup(post);

    expect(
      await service.delayedPostAnalytics('org-1', 'post-1', 24)
    ).toBeUndefined();
    expect(delayedPostAnalytics).not.toHaveBeenCalled();
  });
});

describe('PostsService, the publish workflow of a post', () => {
  const setup = (describeRun: () => Promise<any>) => {
    const signalWithStart = jest.fn().mockResolvedValue(undefined);
    const getHandle = jest.fn(() => ({ describe: describeRun }));
    const service = new PostsService(
      ...([...Array(11).fill({})] as [
        any,
        any,
        any,
        any,
        any,
        any,
        any,
        any,
        any,
        any,
        any
      ])
    );
    (service as any)._temporalService = {
      client: {
        getRawClient: () => ({ workflow: { signalWithStart, getHandle } }),
      },
    };
    return { service, signalWithStart, getHandle };
  };
  const run = (name: string) => async () => ({
    status: { name },
    runId: 'run-1',
  });

  it.each([
    ['a waiting one', run('RUNNING'), 'run-1'],
    ['a finished one', run('COMPLETED'), undefined],
    ['none', () => Promise.reject(new Error('not found')), undefined],
  ])('names the run of %s', async (_name, describeRun, expected) => {
    const { service, getHandle } = setup(describeRun as any);
    expect(await service.publishRun('post-1')).toBe(expected);
    expect(getHandle).toHaveBeenCalledWith('post_post-1');
  });

  it('is started without ending one that already runs', async () => {
    const { service, signalWithStart } = setup(run('RUNNING'));
    await service.ensureWorkflow('youtube', 'post-1', 'org-1');
    expect(signalWithStart).toHaveBeenCalledWith(
      'postWorkflowV113',
      expect.objectContaining({
        workflowId: 'post_post-1',
        workflowIdConflictPolicy: 'USE_EXISTING',
        args: [
          { taskQueue: 'youtube', postId: 'post-1', organizationId: 'org-1' },
        ],
      })
    );
  });
});

describe('PostsService.getChannelPostsAnalytics', () => {
  it('names every metric for machines and leaves the curves out', async () => {
    const service = new PostsService(
      {
        getPublishedPostsByIntegration: async () => [
          { id: 'post-1', content: 'Bölüm', image: '[]' },
        ],
      } as any,
      { getSocialIntegration: () => ({ postAnalytics: jest.fn() }) } as any,
      { getIntegrationById: async () => ({ providerIdentifier: 'x' }) } as any,
      ...(Array(8).fill({}) as [any, any, any, any, any, any, any, any])
    );
    jest.spyOn(service, 'checkPostAnalytics').mockResolvedValue([
      { key: 'views', label: 'Views', total: '12', data: [] },
      { label: 'Likes', data: [{ total: '3', date: '2026-12-22' }] },
      { key: 'audience_retention', label: 'Retention', curve: [], data: [] },
    ] as any);

    const [post] = await service.getChannelPostsAnalytics('org-1', 'c', 7);

    expect(post.analytics).toEqual([
      { key: 'views', label: 'Views', total: '12' },
      { label: 'Likes', total: '3' },
    ]);
  });
});

describe('PostsService.getPosts', () => {
  const post = { id: 'post-1', hasVideo: true };
  const service = new PostsService(
    { getPosts: async () => [post] } as any,
    ...(Array(10).fill({}) as [
      any,
      any,
      any,
      any,
      any,
      any,
      any,
      any,
      any,
      any
    ])
  );

  it('tells the calendar, and only the calendar, that a post has a video', async () => {
    expect(JSON.stringify(await service.getPostsMinified('o', {} as any))).toBe(
      '{"p":[{"i":"post-1","hasVideo":true}]}'
    );
    expect(await service.getPosts('o', {} as any)).toEqual([{ id: 'post-1' }]);
  });
});

describe('PostsService.getPostsPage', () => {
  const image = JSON.stringify([
    { id: 'm-1', path: 'https://app/uploads/a.mp4', thumbnail: null },
  ]);
  const row = (id: string, day: number, providerIdentifier: string) => ({
    id,
    image,
    publishDate: new Date(Date.UTC(2026, 11, day)),
    intervalInDays: null as number | null,
    state: 'QUEUE',
    integration: { providerIdentifier },
  });
  const service = () =>
    new PostsService(
      new PostsRepository(
        {
          model: {
            post: {
              findMany: jest.fn(async ({ where, select }: any) =>
                where.intervalInDays
                  ? []
                  : [row('b', 3, 'x'), row('a', 2, 'youtube')]
                      .filter(
                        ({ integration }) =>
                          where.integration.providerIdentifier?.in.includes(
                            integration.providerIdentifier
                          ) ?? true
                      )
                      .map((post) =>
                        select.image ? post : { ...post, image: undefined }
                      )
              ),
            },
          },
        } as any,
        ...(Array(6).fill({}) as [any, any, any, any, any, any])
      ),
      ...(Array(11).fill({}) as [
        any,
        any,
        any,
        any,
        any,
        any,
        any,
        any,
        any,
        any,
        any
      ])
    );
  const query = { startDate: '2026-12-01', endDate: '2026-12-31' };

  it('gives the files of a post only to who asks for them', async () => {
    const plain = await service().getPostsPage('o', query as any, 100);
    expect(plain).toMatchObject({ total: 2, hasMore: false });
    for (const post of plain.posts) {
      expect(post).not.toHaveProperty('image');
      expect(post).not.toHaveProperty('attachments');
      // only the calendar shows it
      expect(post).not.toHaveProperty('hasVideo');
    }

    const { posts } = await service().getPostsPage(
      'o',
      { ...query, includeAttachments: true } as any,
      100
    );
    expect(posts.map((post: any) => post.attachments)).toEqual([
      [{ id: 'm-1', path: 'https://app/uploads/a.mp4' }],
      [{ id: 'm-1', path: 'https://app/uploads/a.mp4' }],
    ]);
    expect(posts[0]).not.toHaveProperty('image');
    expect(posts[0]).not.toHaveProperty('hasVideo');
  });

  it('gives only the posts of the asked providers', async () => {
    const { posts, total } = await service().getPostsPage(
      'o',
      query as any,
      100,
      ['youtube']
    );
    expect([total, posts.map((post: any) => post.id)]).toEqual([1, ['a']]);
    expect(posts[0]).not.toHaveProperty('hasVideo');
  });

  it('gives a page by date', async () => {
    expect(
      await service().getPostsPage('o', { ...query, page: 0 } as any, 1)
    ).toMatchObject({
      posts: [{ id: 'a' }],
      total: 2,
      page: 0,
      limit: 1,
      hasMore: true,
    });
  });
});

describe('PostsService.isPostOfProviders', () => {
  it('knows a post only on a channel of the providers', async () => {
    const getPostTimeline = jest.fn(async (id: string, org: string) =>
      org === 'org-1' && id !== 'missing'
        ? {
            integration:
              id === 'no-channel' ? null : { providerIdentifier: 'youtube' },
          }
        : null
    );
    const service = new PostsService(
      { getPostTimeline } as any,
      ...(Array(11).fill({}) as [
        any,
        any,
        any,
        any,
        any,
        any,
        any,
        any,
        any,
        any,
        any
      ])
    );
    const known = (org: string, id: string, providers: string[]) =>
      service.isPostOfProviders(org, id, providers);

    expect(await known('org-1', 'post-1', ['youtube'])).toBe(true);
    expect(await known('org-1', 'post-1', ['x'])).toBe(false);
    expect(await known('org-1', 'no-channel', ['youtube'])).toBe(false);
    expect(await known('org-1', 'missing', ['youtube'])).toBe(false);
    expect(await known('org-2', 'post-1', ['youtube'])).toBe(false);
  });
});

describe('PostsRepository, a video in the lists of the calendar', () => {
  const row = {
    id: 'post-1',
    group: 'g',
    integrationId: 'c',
    content: 'Bölüm 12',
    publishDate: new Date('2026-12-22T18:00:00.000Z'),
    image: '[{"path":"https://app/uploads/a.mp4"}]',
  };
  const repository = (image: string) => {
    const post = {
      findMany: jest.fn().mockResolvedValue([{ ...row, image }]),
      count: jest.fn().mockResolvedValue(1),
    };
    return new PostsRepository(
      { model: { post } } as any,
      ...(Array(6).fill({}) as [any, any, any, any, any, any])
    );
  };

  it.each([
    ['a video', row.image, true],
    ['a picture', '[{"path":"https://app/uploads/a.png"}]', false],
  ])(
    'says for %s if there is one, without the files',
    async (_n, image, has) => {
      const lists = [
        await repository(image).getPosts('o', {
          startDate: '2026-12-01',
          endDate: '2026-12-31',
        } as any),
        (await repository(image).getPostsList('o', {} as any)).posts,
        (await repository(image).searchPosts('o', { keywords: 'bölüm' } as any))
          .posts,
      ];

      for (const [post] of lists) {
        expect(post).toMatchObject({ id: 'post-1', hasVideo: has });
        expect(post).not.toHaveProperty('image');
      }
    }
  );
});

describe('PostsService languages of a video', () => {
  const srt = '1\n00:00:00,000 --> 00:00:02,000\nMerhaba\n';
  const english = {
    from: 'tr',
    language: 'en',
    title: 'Episode 4',
    description: 'About',
  };

  const setup = (overrides: Record<string, any> = {}) => {
    const channel = {
      videoTexts: jest.fn().mockResolvedValue({
        title: 'Bölüm 4',
        description: '',
        language: '',
        languages: ['ar'],
      }),
      videoCaptions: jest.fn().mockResolvedValue('from the platform'),
      addVideoLanguage: jest.fn().mockResolvedValue(undefined),
      uploadCaptions: jest.fn().mockResolvedValue('uploaded'),
    };
    const service = new PostsService(
      {
        getPostById: jest.fn().mockResolvedValue({
          id: 'post-1',
          integrationId: 'channel-1',
          state: 'PUBLISHED',
          releaseId: 'video-1',
          deletedAt: null,
          image: '[{"path":"https://cdn.example/a.mp4"}]',
          settings: JSON.stringify({
            captions: srt,
            captions_language: 'tr_TR',
          }),
          integration: {
            id: 'channel-1',
            organizationId: 'org-1',
            providerIdentifier: 'plain',
          },
          ...overrides,
        }),
      } as any,
      { getSocialIntegration: () => ({ captionsLanguage: 'tr' }) } as any,
      channel as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any
    );
    return { service, channel };
  };

  it('reads what the platform has now', async () => {
    const { service, channel } = setup();
    expect(await service.videoLanguages('org-1', 'post-1')).toEqual({
      title: 'Bölüm 4',
      description: '',
      // the platform does not know it: the one captions are offered in first
      language: 'tr',
      languages: ['ar'],
    });
    expect(channel.videoTexts).toHaveBeenCalledWith(
      'org-1',
      'channel-1',
      'video-1'
    );
  });

  it('takes the captions of the post before it asks the platform', async () => {
    const { service, channel } = setup();
    expect(await service.videoCaptions('org-1', 'post-1', 'tr')).toEqual({
      captions: srt,
    });
    expect(channel.videoCaptions).not.toHaveBeenCalled();

    // those of the post are in another language
    expect(await service.videoCaptions('org-1', 'post-1', 'de')).toEqual({
      captions: 'from the platform',
    });
    expect(channel.videoCaptions).toHaveBeenCalledWith(
      'org-1',
      'channel-1',
      'video-1',
      'de'
    );
  });

  it('adds the texts, and the captions when there are some', async () => {
    const { service, channel } = setup();
    expect(
      await service.addVideoLanguage('org-1', 'post-1', {
        ...english,
        captions: srt,
      })
    ).toEqual({ captions: 'uploaded' });
    expect(channel.addVideoLanguage).toHaveBeenCalledWith(
      'org-1',
      'channel-1',
      'video-1',
      'tr',
      { language: 'en', title: 'Episode 4', description: 'About' }
    );
    expect(channel.uploadCaptions).toHaveBeenCalledWith(
      'channel-1',
      'video-1',
      { srt, language: 'en' },
      'org-1'
    );

    channel.uploadCaptions.mockClear();
    expect(await service.addVideoLanguage('org-1', 'post-1', english)).toEqual({
      captions: null,
    });
    expect(channel.uploadCaptions).not.toHaveBeenCalled();
  });

  it('is not there for a post that is no published video', async () => {
    const { service, channel } = setup({ state: 'QUEUE' });
    for (const call of [
      service.videoLanguages('org-1', 'post-1'),
      service.videoCaptions('org-1', 'post-1', 'tr'),
      service.addVideoLanguage('org-1', 'post-1', english),
    ]) {
      await expect(call).rejects.toMatchObject({
        response: { code: 'captions_not_published' },
      });
    }
    expect(channel.addVideoLanguage).not.toHaveBeenCalled();
  });
});
