import 'reflect-metadata';
import { ValidationPipe } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { CommentsController } from '@gitroom/backend/api/routes/comments.controller';
import { PostsController } from '@gitroom/backend/api/routes/posts.controller';
import { PoliciesGuard } from '@gitroom/backend/services/auth/permissions/permissions.guard';
import { PermissionsService } from '@gitroom/backend/services/auth/permissions/permissions.service';
import { AiTextsService } from '@gitroom/nestjs-libraries/chat/ai.texts.service';
import { SubscriptionService } from '@gitroom/nestjs-libraries/database/prisma/subscriptions/subscription.service';
import { PostsService } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.service';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import { WebhooksService } from '@gitroom/nestjs-libraries/database/prisma/webhooks/webhooks.service';
import { AgentGraphService } from '@gitroom/nestjs-libraries/agent/agent.graph.service';
import { ShortLinkService } from '@gitroom/nestjs-libraries/short-linking/short.link.service';
import { ExtractContentService } from '@gitroom/nestjs-libraries/openai/extract.content.service';

jest.mock('@gitroom/nestjs-libraries/chat/ai.texts.service', () => ({
  AiTextsService: class {},
}));
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/subscriptions/subscription.service',
  () => ({ SubscriptionService: class {} })
);
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/posts/posts.service',
  () => ({ PostsService: class {} })
);
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service',
  () => ({ IntegrationService: class {} })
);
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/webhooks/webhooks.service',
  () => ({ WebhooksService: class {} })
);
jest.mock('@gitroom/nestjs-libraries/agent/agent.graph.service', () => ({
  AgentGraphService: class {},
}));
jest.mock('@gitroom/nestjs-libraries/short-linking/short.link.service', () => ({
  ShortLinkService: class {},
}));
jest.mock('@gitroom/nestjs-libraries/openai/extract.content.service', () => ({
  ExtractContentService: class {},
}));
jest.mock('@gitroom/nestjs-libraries/throttler/throttler.provider', () => ({
  ThrottlerRealIpGuard: class {
    canActivate() {
      return true;
    }
  },
}));

describe('comments and languages', () => {
  let app: NestExpressApplication;
  let base: string;
  const channels = {
    comments: jest.fn(),
    replyToComment: jest.fn(),
    hideComment: jest.fn(),
  };
  const posts = {
    videoLanguages: jest.fn(),
    videoCaptions: jest.fn(),
    addVideoLanguage: jest.fn(),
  };
  const texts = {
    translate: jest.fn(),
    draftReplies: jest.fn(),
    suggestTexts: jest.fn(),
    collectSubjects: jest.fn(),
    lastSubjects: jest.fn(),
  };

  beforeEach(async () => {
    delete process.env.STRIPE_PUBLISHABLE_KEY;
    for (const mock of Object.values({ ...channels, ...posts, ...texts })) {
      mock.mockReset().mockResolvedValue({ done: true });
    }
    const moduleRef = await Test.createTestingModule({
      controllers: [CommentsController, PostsController],
      providers: [
        PermissionsService,
        { provide: APP_GUARD, useClass: PoliciesGuard },
        { provide: IntegrationService, useValue: channels },
        { provide: PostsService, useValue: posts },
        { provide: AiTextsService, useValue: texts },
        ...[
          SubscriptionService,
          WebhooksService,
          AgentGraphService,
          ShortLinkService,
          ExtractContentService,
        ].map((provide) => ({ provide, useValue: {} })),
      ],
    }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({
      logger: false,
    });
    app.useBodyParser('json', { limit: '1mb' });
    app.use((req: any, _res: any, next: () => void) => {
      req.org = {
        id: 'org-1',
        createdAt: new Date(),
        users: [{ role: 'USER' }],
      };
      next();
    });
    app.useGlobalPipes(new ValidationPipe({ transform: true }));
    await app.listen(0);
    base = `${await app.getUrl()}`.replace('[::1]', 'localhost');
  });

  afterEach(async () => {
    await app.close();
  });

  const call = async (method: string, path: string, body?: object) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return res.status;
  };

  it('lists and answers comments for the organization of the request', async () => {
    expect(await call('GET', '/comments')).toBe(200);
    expect(channels.comments).toHaveBeenCalledWith('org-1');

    expect(
      await call('POST', '/comments/channel-1/reply', {
        commentId: '1_10',
        message: '  Thanks! ',
        seen: ['1_11'],
      })
    ).toBe(201);
    expect(channels.replyToComment).toHaveBeenCalledWith(
      'org-1',
      'channel-1',
      '1_10',
      'Thanks!',
      ['1_11']
    );
  });

  it.each([
    ['no text', { commentId: '1', message: '  ' }],
    ['a text that is too long', { commentId: '1', message: 'a'.repeat(10001) }],
    // the id is a part of the address the reply is sent to
    ['another address as the id', { commentId: '1/../me', message: 'Hi' }],
    ['the address above as the id', { commentId: '..', message: 'Hi' }],
  ])('sends no reply with %s', async (_name, body) => {
    expect(await call('POST', '/comments/channel-1/reply', body)).toBe(400);
    expect(channels.replyToComment).not.toHaveBeenCalled();
  });

  it('hides a comment and shows it again', async () => {
    for (const hidden of [true, false]) {
      expect(
        await call('POST', '/comments/channel-1/hide', {
          commentId: 't1.r1',
          hidden,
        })
      ).toBe(201);
      expect(channels.hideComment).toHaveBeenLastCalledWith(
        'org-1',
        'channel-1',
        't1.r1',
        hidden
      );
    }
  });

  it.each([
    ['another address as the id', { commentId: '1/../me', hidden: true }],
    ['the address above as the id', { commentId: '..', hidden: true }],
    ['no word on what to do', { commentId: '1' }],
    ['a text for it', { commentId: '1', hidden: 'false' }],
  ])('hides nothing with %s', async (_name, body) => {
    expect(await call('POST', '/comments/channel-1/hide', body)).toBe(400);
    expect(channels.hideComment).not.toHaveBeenCalled();
  });

  it('drafts replies to at most ten comments', async () => {
    const comment = {
      id: 'c1',
      own: false,
      text: 'Great!',
      post: 'Episode 4',
      replies: [{ own: true, text: 'Thanks' }],
    };
    expect(
      await call('POST', '/comments/drafts', { comments: [comment] })
    ).toBe(201);
    expect(texts.draftReplies).toHaveBeenCalledWith(
      'org-1',
      expect.objectContaining({ comments: [comment] })
    );
    expect(channels.replyToComment).not.toHaveBeenCalled();

    expect(
      await call('POST', '/comments/drafts', {
        comments: Array(11).fill(comment),
      })
    ).toBe(400);
    expect(texts.draftReplies).toHaveBeenCalledTimes(1);
  });

  it('collects and gives what the comments ask for', async () => {
    expect(await call('GET', '/comments/subjects')).toBe(200);
    expect(texts.lastSubjects).toHaveBeenCalledWith('org-1');
    expect(texts.collectSubjects).not.toHaveBeenCalled();

    expect(await call('POST', '/comments/subjects')).toBe(201);
    expect(texts.collectSubjects).toHaveBeenCalledWith('org-1');
  });

  it('writes texts from the captions of a post', async () => {
    const captions = {
      integration: 'channel-1',
      captions: '1\n00:00:01,000 --> 00:00:02,000\nMerhaba',
      title: '',
      description: '',
    };
    expect(await call('POST', '/posts/caption-texts', captions)).toBe(201);
    expect(texts.suggestTexts).toHaveBeenCalledWith('org-1', captions);

    for (const wrong of [
      { integration: 5 },
      { captions: 'no timings' },
      { captions: `-->${'ğ'.repeat(60 * 1024)}` },
      { title: 'a'.repeat(501) },
      { description: 5 },
    ]) {
      expect(
        await call('POST', '/posts/caption-texts', { ...captions, ...wrong })
      ).toBe(400);
    }
    expect(texts.suggestTexts).toHaveBeenCalledTimes(1);
  });

  it('reads, translates and adds the languages of a video', async () => {
    expect(await call('GET', '/posts/post-1/languages')).toBe(200);
    expect(posts.videoLanguages).toHaveBeenCalledWith('org-1', 'post-1');

    expect(await call('GET', '/posts/post-1/captions?language=tr')).toBe(200);
    expect(posts.videoCaptions).toHaveBeenCalledWith('org-1', 'post-1', 'tr');

    const part = {
      from: 'tr',
      language: 'en',
      title: 'Bölüm 4',
      maxTitle: 100,
      description: '',
      lines: ['Merhaba'],
    };
    expect(await call('POST', '/posts/translate', part)).toBe(201);
    expect(texts.translate).toHaveBeenCalledWith('org-1', part);

    const english = {
      from: 'tr',
      language: 'en',
      title: 'Episode 4',
      description: '',
    };
    expect(await call('POST', '/posts/post-1/languages', english)).toBe(201);
    expect(posts.addVideoLanguage).toHaveBeenCalledWith(
      'org-1',
      'post-1',
      english
    );
  });

  it('refuses a language and captions that are none', async () => {
    const english = {
      from: 'tr',
      language: 'en',
      title: 'Episode 4',
      description: '',
    };
    expect(await call('GET', '/posts/post-1/captions?language=tr%26id')).toBe(
      400
    );
    for (const wrong of [
      { language: 'english language' },
      { title: '' },
      { title: 'a'.repeat(501) },
      { captions: 'no timings' },
    ]) {
      expect(
        await call('POST', '/posts/post-1/languages', { ...english, ...wrong })
      ).toBe(400);
    }
    expect(posts.videoCaptions).not.toHaveBeenCalled();
    expect(posts.addVideoLanguage).not.toHaveBeenCalled();
  });
});
