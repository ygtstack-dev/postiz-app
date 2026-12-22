import { HttpException } from '@nestjs/common';
import { PostsCompareTool } from '@gitroom/nestjs-libraries/chat/tools/posts.compare.tool';
import { PostHistoryTool } from '@gitroom/nestjs-libraries/chat/tools/post.history.tool';
import { BestTimesTool } from '@gitroom/nestjs-libraries/chat/tools/best.times.tool';
import { PostsScorecardTool } from '@gitroom/nestjs-libraries/chat/tools/posts.scorecard.tool';

jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/post-metrics/post-metrics.service',
  () => ({ PostMetricsService: class {} })
);

describe('the tools of the kept numbers', () => {
  const date = new Date('2026-12-20T17:00:00.000Z');
  const views = { key: 'views', label: 'Views', value: 120 };
  const curve = [{ position: 0.5, value: 0.6 }];

  // the answer passes the schema the client of the tool is told
  const run = async (
    Tool: new (service: any) => { run(): any },
    service: Record<string, jest.Mock>,
    input: Record<string, any>
  ) => {
    const tool = new Tool(service).run();
    const result = await tool.execute(tool.inputSchema.parse(input), {
      requestContext: new Map([
        ['organization', JSON.stringify({ id: 'org-1' })],
      ]),
    });
    expect(tool.outputSchema.parse(result)).toEqual(result);
    return result.output;
  };

  it('compares the posts of a channel', async () => {
    const compare = jest.fn().mockResolvedValue({
      hours: 24,
      medians: [views],
      retention: { median: curve, posts: [{ id: 'post-1', curve }] },
      posts: [
        {
          id: 'post-1',
          content: 'Episode',
          publishDate: date,
          releaseURL: null,
          capturedAt: date,
          waiting: true,
          metrics: [views],
        },
      ],
    });

    const output = await run(PostsCompareTool, { compare }, { id: 'channel' });

    expect(compare).toHaveBeenCalledWith('org-1', 'channel', 24);
    expect(output).toEqual({
      hours: 24,
      medians: [views],
      medianRetention: curve,
      posts: [
        {
          id: 'post-1',
          content: 'Episode',
          publishDate: '2026-12-20T17:00:00',
          releaseURL: '',
          waiting: true,
          metrics: [views],
        },
      ],
    });
  });

  it('shows how a post grew', async () => {
    const age = {
      hours: 24,
      capturedAt: date,
      waiting: false,
      metrics: [
        views,
        { ...views, key: 'audience_retention', curve, seconds: 60 },
      ],
    };
    const history = jest.fn().mockResolvedValue([age]);

    expect(await run(PostHistoryTool, { history }, { id: 'post-1' })).toEqual({
      ages: [{ ...age, capturedAt: '2026-12-20T17:00:00' }],
    });
    expect(history).toHaveBeenCalledWith('org-1', 'post-1');
  });

  it('shows the best times in the time zone asked for', async () => {
    const times = {
      posts: 12,
      missing: 0,
      median: 100,
      hours: [{ value: 21, posts: 4, median: 230 }],
      weekdays: [],
    };
    const bestTimes = jest.fn().mockResolvedValue(times);
    const input = { id: 'channel', timezone: 'Europe/Istanbul' };

    expect(await run(BestTimesTool, { bestTimes }, input)).toEqual(times);
    expect(bestTimes).toHaveBeenCalledWith(
      'org-1',
      'channel',
      'Europe/Istanbul'
    );
    await expect(
      run(BestTimesTool, { bestTimes }, { ...input, timezone: 'Nowhere' })
    ).rejects.toThrow('Not an IANA time zone');
  });

  it('shows the episodes over all the channels', async () => {
    const totals = { views: 350, likes: 25, comments: null, shares: null };
    const scorecard = jest.fn().mockResolvedValue({
      hours: 24,
      episodes: [
        {
          id: 'batch-1',
          title: 'Episode',
          publishDate: date,
          capturedAt: date,
          score: 1.5,
          totals,
          channels: [
            {
              postId: 'post-1',
              integration: {
                id: 'channel',
                name: 'Show',
                picture: 'https://picture',
                providerIdentifier: 'youtube',
              },
              releaseURL: 'https://youtu.be/1',
              views: 350,
              score: 1.5,
              waiting: false,
              metrics: [views],
            },
          ],
        },
      ],
    });

    const output = await run(PostsScorecardTool, { scorecard }, { hours: 24 });

    expect(scorecard).toHaveBeenCalledWith('org-1', 24);
    expect(output.episodes[0]).toMatchObject({
      title: 'Episode',
      publishDate: '2026-12-20T17:00:00',
      totals,
      channels: [{ name: 'Show', platform: 'youtube', views: 350 }],
    });
  });

  it.each([
    [PostsCompareTool, 'compare'],
    [BestTimesTool, 'bestTimes'],
  ])('says when the channel is not found', async (Tool: any, method) => {
    expect(
      await run(
        Tool,
        {
          [method]: jest
            .fn()
            .mockRejectedValue(new HttpException('Channel not found', 404)),
        },
        { id: 'other' }
      )
    ).toEqual({ errors: 'Channel not found' });
  });

  it('takes only an age the numbers are kept at', async () => {
    const compare = jest.fn();
    await expect(
      run(PostsCompareTool, { compare }, { id: 'channel', hours: 48 })
    ).rejects.toThrow();
    expect(compare).not.toHaveBeenCalled();
  });
});
