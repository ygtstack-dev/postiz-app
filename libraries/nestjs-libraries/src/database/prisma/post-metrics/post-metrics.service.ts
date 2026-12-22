import { HttpException, Injectable } from '@nestjs/common';
import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc';
import timezonePlugin from 'dayjs/plugin/timezone';
import { groupBy } from 'lodash';
import { PostMetricsRepository } from '@gitroom/nestjs-libraries/database/prisma/post-metrics/post-metrics.repository';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import { PostsService } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.service';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import { metricHours } from '@gitroom/nestjs-libraries/dtos/analytics/post.metrics.dto';
import { stripHtmlValidation } from '@gitroom/helpers/utils/strip.html.validation';

dayjs.extend(utc);
dayjs.extend(timezonePlugin);

export interface PostMetric {
  key?: string;
  label: string;
  value: number;
  average?: boolean;
  ratio?: boolean;
}

// a post can go out later than planned, the workflow tries for up to two days
const LATE_PUBLISH_HOURS = 48;
const CAPTURE_PAGE = 50;
// a post without numbers (deleted there, no permission) is not asked for more
const CAPTURE_LOOKS = 3;
const COMPARE_POSTS = 50;
const BEST_TIME_POSTS = 200;
const BEST_TIME_MIN_POSTS = 10;
const BEST_TIME_MIN_GROUP = 3;
// a platform counts one or the other
const VIEW_KEYS = ['views', 'plays'];

@Injectable()
export class PostMetricsService {
  constructor(
    private _postMetricsRepository: PostMetricsRepository,
    private _postsService: PostsService,
    private _integrationService: IntegrationService
  ) {}

  // Stores the metrics of the posts that reached one of the ages. An age that
  // was missed by too much is skipped, it would not compare. Returns the
  // cursor of the next page, null after the last.
  async capture(cursor?: string) {
    const now = dayjs();
    const posts = await this._postMetricsRepository.getPublishedAround(
      metricHours.map((hours) => ({
        gte: now
          .subtract(this.latest(hours) + LATE_PUBLISH_HOURS, 'hour')
          .toDate(),
        lte: now.subtract(hours, 'hour').toDate(),
      })),
      CAPTURE_PAGE,
      cursor
    );
    const captured = await this._postMetricsRepository.getCaptured(
      posts.map((p) => p.id)
    );

    for (const post of posts) {
      const age = now.diff(this.publishedAt(post), 'hour', true);
      const hours = metricHours.find((p) => age >= p && age <= this.latest(p));
      if (
        !hours ||
        captured.some(
          (row) =>
            row.postId === post.id &&
            row.hours === hours &&
            this.isOfPublication(row, post)
        )
      ) {
        continue;
      }

      const key = `post-metrics:${post.id}:${hours}:${+this.publishedAt(post)}`;
      const looks = Number(await ioRedis.get(key)) || 0;
      if (looks >= CAPTURE_LOOKS) {
        continue;
      }
      await ioRedis.set(key, String(looks + 1), 'EX', 4 * 24 * 60 * 60);

      try {
        const analytics = await this._postsService.checkPostAnalytics(
          post.organizationId,
          post.id,
          30,
          false,
          true
        );
        const metrics = (Array.isArray(analytics) ? analytics : [])
          .filter(
            (metric) =>
              (metric.total ?? '') !== '' && Number.isFinite(+metric.total!)
          )
          .map((metric) => ({
            key: metric.key,
            label: metric.label,
            value: +metric.total!,
            ...(metric.average ? { average: true } : {}),
            ...(metric.ratio ? { ratio: true } : {}),
          }));
        if (!metrics.length) {
          continue;
        }

        await this._postMetricsRepository.save({
          organizationId: post.organizationId,
          integrationId: post.integrationId,
          postId: post.id,
          hours,
          metrics: JSON.stringify(metrics),
        });
      } catch (err) {
        console.error(
          `Could not capture the metrics of post ${post.id}:`,
          (err as Error)?.message
        );
      }
    }

    return posts.length === CAPTURE_PAGE ? posts[posts.length - 1].id : null;
  }

  private latest(hours: number) {
    return hours + Math.max(2, hours * 0.1);
  }

  private publishedAt(post: { publishedAt: Date | null; publishDate: Date }) {
    return post.publishedAt || post.publishDate;
  }

  // the numbers from before a post was published again are not of this one
  private isOfPublication(
    row: { createdAt: Date },
    post: { publishedAt: Date | null; publishDate: Date }
  ) {
    return row.createdAt >= this.publishedAt(post);
  }

  async history(orgId: string, postId: string) {
    const [post] = await this._postMetricsRepository.getPosts(orgId, [postId]);
    if (!post) {
      return [];
    }

    return (await this._postMetricsRepository.getPostRows(orgId, postId))
      .filter((row) => this.isOfPublication(row, post))
      .map((row) => ({
        hours: row.hours,
        capturedAt: row.createdAt,
        metrics: JSON.parse(row.metrics) as PostMetric[],
      }));
  }

  // The posts of a channel at the same age, newest first
  async compare(orgId: string, integrationId: string, hours: number) {
    const posts = await this.channelPosts(
      orgId,
      integrationId,
      hours,
      COMPARE_POSTS
    );
    const metrics = groupBy(
      posts.flatMap((post) => post.metrics),
      (metric) => metric.key || metric.label
    );

    return {
      hours,
      medians: Object.values(metrics).map((list) => ({
        ...list[0],
        value: this.median(list.map((metric) => metric.value)),
      })),
      posts: posts.map(({ publishedAt, content, ...post }) => ({
        ...post,
        // by characters, so an emoji or a styled letter is never cut in half
        content: Array.from(stripHtmlValidation('normal', content || '', true))
          .slice(0, 200)
          .join(''),
      })),
    };
  }

  // The first day of the posts of a channel by the hour and the weekday they
  // went out. The median, so one episode that took off does not decide.
  async bestTimes(orgId: string, integrationId: string, timezone: string) {
    const posts = (
      await this.channelPosts(orgId, integrationId, 24, BEST_TIME_POSTS)
    ).flatMap((post) => {
      // not every channel sends a key
      const views = post.metrics.find((p) =>
        VIEW_KEYS.includes(p.key || p.label.toLowerCase())
      );
      return views
        ? [
            {
              date: dayjs(this.publishedAt(post)).tz(timezone),
              views: views.value,
            },
          ]
        : [];
    });
    const missing = Math.max(0, BEST_TIME_MIN_POSTS - posts.length);
    const by = (value: (post: (typeof posts)[number]) => number) =>
      missing
        ? []
        : Object.entries(groupBy(posts, value))
            .filter(([, list]) => list.length >= BEST_TIME_MIN_GROUP)
            .map(([group, list]) => ({
              value: +group,
              posts: list.length,
              median: this.median(list.map((post) => post.views)),
            }))
            .sort((a, b) => b.median - a.median);

    return {
      posts: posts.length,
      missing,
      median: this.median(posts.map((post) => post.views)),
      hours: by((post) => post.date.hour()),
      // 0 is Sunday
      weekdays: by((post) => post.date.day()),
    };
  }

  private async channelPosts(
    orgId: string,
    integrationId: string,
    hours: number,
    take: number
  ) {
    if (
      !(await this._integrationService.getIntegrationById(orgId, integrationId))
    ) {
      throw new HttpException(
        { code: 'channel_not_found', message: 'Channel not found' },
        404
      );
    }

    const rows = await this._postMetricsRepository.getChannelRows(
      orgId,
      integrationId,
      hours,
      take
    );
    const posts = await this._postMetricsRepository.getPosts(
      orgId,
      rows.map((row) => row.postId)
    );

    return rows.flatMap((row) => {
      const post = posts.find((p) => p.id === row.postId);
      return post && this.isOfPublication(row, post)
        ? [
            {
              ...post,
              capturedAt: row.createdAt,
              metrics: JSON.parse(row.metrics) as PostMetric[],
            },
          ]
        : [];
    });
  }

  private median(values: number[]) {
    const sorted = [...values].sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2
      ? sorted[middle]
      : ((sorted[middle - 1] || 0) + (sorted[middle] || 0)) / 2;
  }
}
