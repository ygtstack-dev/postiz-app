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
}
