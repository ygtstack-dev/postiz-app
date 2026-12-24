import { Controller, Get, Param, Query } from '@nestjs/common';
import { Organization } from '@prisma/client';
import { GetOrgFromRequest } from '@gitroom/nestjs-libraries/user/org.from.request';
import { ApiTags } from '@nestjs/swagger';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import { PostsService } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.service';
import { ChannelVideosDto } from '@gitroom/nestjs-libraries/dtos/analytics/channel.videos.dto';
import {
  BestTimesDto,
  ComparePostsDto,
} from '@gitroom/nestjs-libraries/dtos/analytics/post.metrics.dto';
import { PostMetricsService } from '@gitroom/nestjs-libraries/database/prisma/post-metrics/post-metrics.service';

@ApiTags('Analytics')
@Controller('/analytics')
export class AnalyticsController {
  constructor(
    private _integrationService: IntegrationService,
    private _postsService: PostsService,
    private _postMetricsService: PostMetricsService
  ) {}

  @Get('/scorecard')
  async scorecard(
    @GetOrgFromRequest() org: Organization,
    @Query() query: ComparePostsDto
  ) {
    return this._postMetricsService.scorecard(org.id, query.hours || 168);
  }

  @Get('/:integration')
  async getIntegration(
    @GetOrgFromRequest() org: Organization,
    @Param('integration') integration: string,
    @Query('date') date: string
  ) {
    return this._integrationService.checkAnalytics(org, integration, date);
  }

  @Get('/:integration/posts')
  async getIntegrationPosts(
    @GetOrgFromRequest() org: Organization,
    @Param('integration') integration: string,
    @Query('date') date: string
  ) {
    return this._postsService.getChannelPostsAnalytics(
      org.id,
      integration,
      +date
    );
  }

  @Get('/:integration/videos')
  async getChannelVideos(
    @GetOrgFromRequest() org: Organization,
    @Param('integration') integration: string,
    @Query() query: ChannelVideosDto
  ) {
    return this._integrationService.channelVideos(
      org.id,
      integration,
      query.days || 30
    );
  }

  @Get('/:integration/countries')
  async viewerCountries(
    @GetOrgFromRequest() org: Organization,
    @Param('integration') integration: string
  ) {
    return this._integrationService.viewerCountries(org.id, integration);
  }

  @Get('/:integration/sources')
  async viewerSources(
    @GetOrgFromRequest() org: Organization,
    @Param('integration') integration: string
  ) {
    return this._integrationService.viewerSources(org.id, integration);
  }

  @Get('/:integration/compare')
  async comparePosts(
    @GetOrgFromRequest() org: Organization,
    @Param('integration') integration: string,
    @Query() query: ComparePostsDto
  ) {
    return this._postMetricsService.compare(
      org.id,
      integration,
      query.hours || 24
    );
  }

  @Get('/:integration/best-times')
  async bestTimes(
    @GetOrgFromRequest() org: Organization,
    @Param('integration') integration: string,
    @Query() query: BestTimesDto
  ) {
    return this._postMetricsService.bestTimes(
      org.id,
      integration,
      query.timezone || 'UTC'
    );
  }

  @Get('/post/:postId/history')
  async postHistory(
    @GetOrgFromRequest() org: Organization,
    @Param('postId') postId: string
  ) {
    return this._postMetricsService.history(org.id, postId);
  }

  @Get('/post/:postId/moments')
  async postMoments(
    @GetOrgFromRequest() org: Organization,
    @Param('postId') postId: string
  ) {
    return this._postMetricsService.moments(org.id, postId);
  }

  @Get('/post/:postId')
  async getPostAnalytics(
    @GetOrgFromRequest() org: Organization,
    @Param('postId') postId: string,
    @Query('date') date: string
  ) {
    return this._postsService.checkPostAnalytics(org.id, postId, +date);
  }
}
