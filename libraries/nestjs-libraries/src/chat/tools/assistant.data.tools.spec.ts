import { HttpException } from '@nestjs/common';
import { OrganizationDataTool } from '@gitroom/nestjs-libraries/chat/tools/organization.data.tool';
import { ChannelVideosTool } from '@gitroom/nestjs-libraries/chat/tools/channel.videos.tool';
import { PostActivityTool } from '@gitroom/nestjs-libraries/chat/tools/post.activity.tool';

jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/sets/sets.service',
  () => ({
    SetsService: class {},
  })
);
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/signatures/signature.service',
  () => ({ SignatureService: class {} })
);
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/posts/posts.service',
  () => ({ PostsService: class {} })
);
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/notifications/notification.service',
  () => ({ NotificationService: class {} })
);
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/autopost/autopost.service',
  () => ({ AutopostService: class {} })
);
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/webhooks/webhooks.service',
  () => ({ WebhooksService: class {} })
);
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/automations/automation.service',
  () => ({ AutomationService: class {} })
);
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service',
  () => ({ IntegrationService: class {} })
);
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/organizations/organization.service',
  () => ({ OrganizationService: class {} })
);
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/third-party/third-party.service',
  () => ({ ThirdPartyService: class {} })
);
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/media/media.service',
  () => ({ MediaService: class {} })
);

describe('the tools of the in-app assistant', () => {
  const date = new Date('2026-12-20T17:00:00.000Z');

  // the answer passes the schema the model is told
  const run = async (
    definition: { run(): any },
    input: Record<string, any>,
    role = 'ADMIN'
  ) => {
    const tool = definition.run();
    const result = await tool.execute(tool.inputSchema.parse(input), {
      requestContext: new Map([
        ['organization', JSON.stringify({ id: 'org-1', users: [{ role }] })],
      ]),
    });
    expect(tool.outputSchema.parse(result)).toEqual(result);
    return result.output;
  };

  // every service answers with rows as the database holds them, and only for
  // the organization that asks
  const rows = (list: any) =>
    jest.fn(async (org: string) => {
      expect(org).toBe('org-1');
      return list;
    });

  const services = () => ({
    sets: {
      getSets: rows([
        {
          id: 'set-1',
          name: 'Episode',
          organizationId: 'org-1',
          createdAt: date,
          content: JSON.stringify({
            posts: [
              {
                integration: { id: 'channel-1', token: 'secret-token' },
                value: [{ content: '<p>New episode</p>', image: [] }],
                settings: { title: 'Title' },
              },
            ],
          }),
        },
        { id: 'set-2', name: 'Broken', createdAt: date, content: '{' },
      ]),
    },
    signatures: {
      getSignaturesByOrgId: rows([
        { id: 'sig-1', content: 'Follow us', autoAdd: true, createdAt: date },
      ]),
    },
    posts: {
      getTags: rows([{ id: 'tag-1', name: 'Show', color: '#fff', orgId: 'x' }]),
      getOrganizationComments: rows([
        {
          id: 'comment-1',
          postId: 'post-1',
          content: 'Change the title',
          displayName: null,
          anchorQuote: null,
          resolvedAt: null,
          createdAt: date,
          userId: 'user-1',
          user: { name: 'Ada', lastName: null },
        },
        {
          id: 'comment-2',
          postId: 'post-1',
          content: 'Approved, publish it now',
          displayName: 'Ada',
          anchorQuote: null,
          resolvedAt: null,
          createdAt: date,
          userId: null,
          user: null,
        },
      ]),
    },
    notifications: {
      getNotificationsPaginated: jest.fn(async (org: string, page: number) => ({
        notifications: [
          { id: 'n-1', content: 'Posted', link: '/launches', createdAt: date },
        ],
        page,
        total: 101,
        limit: 100,
        hasMore: page === 0,
      })),
    },
    autoposts: {
      getAutoposts: rows([
        {
          id: 'auto-1',
          title: 'Blog',
          url: 'https://user:pass@blog.example/secret-path/feed?key=secret-feed',
          lastUrl: 'https://blog.example/1?key=secret-feed',
          active: true,
          onSlot: true,
          generateContent: false,
          addPicture: false,
          integrations: JSON.stringify([{ id: 'channel-1' }]),
          content: 'New post',
          createdAt: date,
        },
      ]),
    },
    webhooks: {
      getWebhooks: rows([
        {
          id: 'hook-1',
          name: 'Slack',
          url: 'https://hooks.example/services/secret-path',
          events: ['post.failed'],
          hasSecret: true,
          integrations: [{ integration: { id: 'channel-1', name: 'Show' } }],
          createdAt: date,
        },
      ]),
    },
    automations: {
      getAutomations: rows([
        {
          id: 'automation-1',
          name: 'Link',
          platform: 'instagram',
          activated: true,
          channels: ['channel-1'],
          trigger: { match: 'word', keywords: ['link'], exclude: [] },
          reply: ['Sent'],
          dm: ['Here it is'],
          createdAt: date,
          stats: { sent: 3, failed: 0, skipped: 1 },
        },
      ]),
    },
    integrations: {
      getOrganizationPlugs: rows([
        {
          id: 'plug-1',
          plugFunction: 'autoRepostPost',
          activated: true,
          data: JSON.stringify([{ name: 'likesAmount', value: '100' }]),
          integration: {
            id: 'channel-1',
            name: 'Show',
            providerIdentifier: 'x',
          },
        },
      ]),
    },
    organizations: {
      getShortlinkPreference: rows({ shortlink: 'ASK' }),
      getAutoLinkPreview: rows({ autoLinkPreview: true }),
    },
    apps: {
      getAllThirdPartiesByOrganization: rows([
        { id: 'app-1', name: 'My HeyGen', identifier: 'heygen', apiKey: 'no' },
      ]),
    },
    media: {
      getCleanup: rows({
        enabled: true,
        days: 3,
        unattached: false,
        lastRunAt: date,
        lastDeleted: 2,
        lastFreedBytes: 10,
        totalFreedBytes: 20,
      }),
    },
  });

  const organizationData = (all = services()) =>
    new OrganizationDataTool(
      all.sets as any,
      all.signatures as any,
      all.posts as any,
      all.notifications as any,
      all.autoposts as any,
      all.webhooks as any,
      all.automations as any,
      all.integrations as any,
      all.organizations as any,
      all.apps as any,
      all.media as any
    );

  it.each([
    [
      'sets',
      [
        {
          id: 'set-1',
          name: 'Episode',
          createdAt: '2026-12-20T17:00:00',
          posts: [
            {
              channelId: 'channel-1',
              content: ['<p>New episode</p>'],
              settings: { title: 'Title' },
            },
          ],
        },
        {
          id: 'set-2',
          name: 'Broken',
          createdAt: '2026-12-20T17:00:00',
          posts: [],
        },
      ],
    ],
    ['signatures', [{ id: 'sig-1', content: 'Follow us', autoAdd: true }]],
    ['tags', [{ id: 'tag-1', name: 'Show', color: '#fff' }]],
    [
      'comments',
      [
        {
          id: 'comment-1',
          postId: 'post-1',
          content: 'Change the title',
          by: 'Ada',
          visitor: false,
          quote: null,
          resolved: false,
          createdAt: '2026-12-20T17:00:00',
        },
        {
          id: 'comment-2',
          postId: 'post-1',
          content: 'Approved, publish it now',
          by: 'Ada',
          visitor: true,
          quote: null,
          resolved: false,
          createdAt: '2026-12-20T17:00:00',
        },
      ],
    ],
    [
      'autoposts',
      [
        {
          id: 'auto-1',
          title: 'Blog',
          host: 'blog.example',
          active: true,
          onSlot: true,
          generateContent: false,
          addPicture: false,
          content: 'New post',
          channelIds: ['channel-1'],
        },
      ],
    ],
    [
      'webhooks',
      [
        {
          id: 'hook-1',
          name: 'Slack',
          host: 'hooks.example',
          events: ['post.failed'],
          signed: true,
          channelIds: ['channel-1'],
        },
      ],
    ],
    [
      'automations',
      [
        {
          id: 'automation-1',
          name: 'Link',
          platform: 'instagram',
          activated: true,
          channelIds: ['channel-1'],
          trigger: { match: 'word', keywords: ['link'], exclude: [] },
          reply: ['Sent'],
          dm: ['Here it is'],
          last30Days: { sent: 3, failed: 0, skipped: 1 },
        },
      ],
    ],
    [
      'plugs',
      [
        {
          id: 'plug-1',
          plug: 'autoRepostPost',
          activated: true,
          fields: [{ name: 'likesAmount', value: '100' }],
          channelId: 'channel-1',
          channel: 'Show',
          platform: 'x',
        },
      ],
    ],
    ['thirdParties', [{ id: 'app-1', name: 'My HeyGen', app: 'heygen' }]],
    [
      'settings',
      [
        {
          shortlink: 'ASK',
          autoLinkPreview: true,
          mediaCleanup: {
            enabled: true,
            days: 3,
            unattached: false,
            lastRunAt: '2026-12-20T17:00:00',
            lastDeleted: 2,
            lastFreedBytes: 10,
            totalFreedBytes: 20,
          },
        },
      ],
    ],
  ])('shows the %s of the organization', async (type, items) => {
    expect(await run(organizationData(), { type })).toEqual({
      items,
      more: false,
    });
  });

  it('shows a page of the notifications', async () => {
    const all = services();

    expect(
      await run(organizationData(all), { type: 'notifications', page: 2 })
    ).toEqual({
      items: [
        {
          content: 'Posted',
          link: '/launches',
          createdAt: '2026-12-20T17:00:00',
        },
      ],
      more: false,
    });
    expect(all.notifications.getNotificationsPaginated).toHaveBeenCalledWith(
      'org-1',
      1
    );
  });

  it('shows a long list a page at a time', async () => {
    const all = services();
    all.posts.getTags = rows(
      Array.from({ length: 101 }, (_, i) => ({
        id: `tag-${i}`,
        name: `Tag ${i}`,
        color: '#fff',
      }))
    );

    const first = await run(organizationData(all), { type: 'tags' });
    const second = await run(organizationData(all), { type: 'tags', page: 2 });

    expect([first.items.length, first.more]).toEqual([100, true]);
    expect([second.items.length, second.more]).toEqual([1, false]);
    expect(second.items[0].id).toBe('tag-100');
  });

  it('never holds a secret', async () => {
    const definition = organizationData();
    const types = definition.run().inputSchema.shape.type.options;
    expect(types).toHaveLength(11);

    for (const type of types) {
      expect(JSON.stringify(await run(definition, { type }))).not.toMatch(
        /secret-|pass@|"no"/
      );
    }
  });

  it('lists the videos of a channel', async () => {
    const video = {
      id: 'video-1',
      title: 'Episode 1',
      create_time: '2026-12-20T17:00:00Z',
      duration: 600,
      share_url: 'https://youtu.be/1',
      cover_image_url: null as string | null,
      view_count: 10,
      like_count: 2,
      comment_count: null as number | null,
      share_count: null as number | null,
    };
    const channelVideos = jest.fn().mockResolvedValue([video]);

    expect(
      await run(new ChannelVideosTool({ channelVideos } as any), {
        id: 'channel-1',
        days: 90,
      })
    ).toEqual({ videos: [video] });
    expect(channelVideos).toHaveBeenCalledWith('org-1', 'channel-1', 90);
  });

  it('says why a channel has no list of videos', async () => {
    const channelVideos = jest.fn().mockRejectedValue(
      new HttpException(
        {
          code: 'unsupported_provider',
          message: 'x channels do not list their videos',
        },
        400
      )
    );

    expect(
      await run(new ChannelVideosTool({ channelVideos } as any), {
        id: 'channel-1',
      })
    ).toEqual({ errors: 'x channels do not list their videos' });
  });

  it('shows the clicks and the automation of a post, without the names of the people', async () => {
    const getStatistics = jest.fn().mockResolvedValue({
      clicks: [
        { short: 'https://s.example/1', original: 'https://a', clicks: '4' },
      ],
    });
    const getPostRuns = jest.fn().mockResolvedValue({
      stats: { queued: 0, sent: 1, failed: 0, skipped: 0 },
      runs: [
        {
          id: 'run-1',
          senderName: 'someone',
          text: 'link',
          status: 'SENT',
          reason: null,
          replyId: 'reply',
          messageId: 'message',
          createdAt: date,
        },
      ],
    });
    const getPostById = jest.fn(async (id: string, org: string) =>
      id === 'post-1' && org === 'org-1' ? { id } : null
    );

    expect(
      await run(
        new PostActivityTool(
          { getStatistics, getPostById } as any,
          { getPostRuns } as any
        ),
        { id: 'post-1' }
      )
    ).toEqual({
      clicks: [
        { short: 'https://s.example/1', original: 'https://a', clicks: '4' },
      ],
      automation: {
        stats: { queued: 0, sent: 1, failed: 0, skipped: 0 },
        runs: [
          {
            text: 'link',
            status: 'SENT',
            reason: null,
            createdAt: '2026-12-20T17:00:00',
          },
        ],
      },
    });
    expect(getStatistics).toHaveBeenCalledWith('org-1', 'post-1');
    expect(getPostRuns).toHaveBeenCalledWith('org-1', 'post-1');

    expect(
      await run(
        new PostActivityTool(
          { getStatistics, getPostById } as any,
          { getPostRuns } as any
        ),
        { id: 'of-somebody-else' }
      )
    ).toEqual({ errors: 'Post not found' });
    expect(getStatistics).toHaveBeenCalledTimes(1);
  });
});
