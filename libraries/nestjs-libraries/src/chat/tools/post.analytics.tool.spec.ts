jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/posts/posts.service',
  () => ({ PostsService: class {} })
);

import { PostAnalyticsTool } from '@gitroom/nestjs-libraries/chat/tools/post.analytics.tool';

describe('PostAnalyticsTool', () => {
  const run = (analytics: any[]) => {
    const tool = new PostAnalyticsTool({
      checkPostAnalytics: jest.fn().mockResolvedValue(analytics),
      getPostById: jest.fn().mockResolvedValue(null),
    } as any).run();
    const requestContext = new Map([
      ['organization', JSON.stringify({ id: 'org-1' })],
    ]);
    return (tool as any).execute({ id: 'post-1' }, { requestContext });
  };

  it('gives the agent the machine name and the retention curve of a metric', async () => {
    const result = await run([
      {
        key: 'average_watch_time_seconds',
        label: 'Average Seconds Watched',
        percentageChange: 0,
        data: [{ total: '48', date: '2026-12-20' }],
      },
      {
        key: 'audience_retention',
        label: 'Audience Retention',
        percentageChange: 0,
        ratio: true,
        data: [],
        curve: [
          { position: 0, value: 1 },
          { position: 1, value: 0.4 },
        ],
      },
    ]);

    expect(result.output.analytics).toEqual([
      expect.objectContaining({
        key: 'average_watch_time_seconds',
      }),
      expect.objectContaining({
        key: 'audience_retention',
        ratio: true,
        curve: [
          { position: 0, value: 1 },
          { position: 1, value: 0.4 },
        ],
      }),
    ]);
  });
});
