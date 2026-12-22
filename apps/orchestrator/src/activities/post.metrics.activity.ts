import { Injectable } from '@nestjs/common';
import { Activity, ActivityMethod } from 'nestjs-temporal-core';
import { PostMetricsService } from '@gitroom/nestjs-libraries/database/prisma/post-metrics/post-metrics.service';

@Injectable()
@Activity()
export class PostMetricsActivity {
  constructor(private _postMetricsService: PostMetricsService) {}

  // Returns the cursor of the next page of posts, null after the last
  @ActivityMethod()
  async capturePostMetrics({ cursor }: { cursor?: string }) {
    return this._postMetricsService.capture(cursor);
  }

  // Returns the cursor of the next page of kept numbers, null after the last
  @ActivityMethod()
  async completePostMetrics({ cursor }: { cursor?: string }) {
    return this._postMetricsService.complete(cursor);
  }

  // Returns the cursor of the next page of organizations, null after the last
  @ActivityMethod()
  async sendWeeklySummaries({ cursor }: { cursor?: string }) {
    return this._postMetricsService.weeklySummaries(cursor);
  }
}
