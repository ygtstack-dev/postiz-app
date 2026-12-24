import { Global, Injectable, Module, OnModuleInit } from '@nestjs/common';
import { TemporalService } from 'nestjs-temporal-core';
import { WorkflowExecutionAlreadyStartedError } from '@temporalio/client';

@Injectable()
export class InfiniteWorkflowRegister implements OnModuleInit {
  constructor(private _temporalService: TemporalService) {}

  async onModuleInit(): Promise<void> {
    if (!!process.env.RUN_CRON) {
      try {
        await this._temporalService.client
          ?.getRawClient()
          ?.workflow?.start('missingPostWorkflow', {
            workflowId: 'missing-post-workflow',
            taskQueue: 'main',
          });
      } catch (err) {}

      try {
        await this._temporalService.client
          ?.getRawClient()
          ?.workflow?.start('automationCleanupWorkflow', {
            workflowId: 'automation-cleanup-workflow',
            taskQueue: 'main',
          });
      } catch (err) {}

      try {
        await this._temporalService.client
          ?.getRawClient()
          ?.workflow?.start('upcomingPostsWorkflow', {
            workflowId: 'upcoming-posts-workflow',
            taskQueue: 'main',
          });
      } catch (err) {}

      try {
        await this._temporalService.client
          ?.getRawClient()
          ?.workflow?.start('postMetricsWorkflow', {
            workflowId: 'post-metrics-workflow',
            taskQueue: 'main',
          });
      } catch (err) {}

      try {
        await this._temporalService.client
          ?.getRawClient()
          ?.workflow?.start('chatNotificationsWorkflow', {
            workflowId: 'chat-notifications-workflow',
            taskQueue: 'main',
          });
      } catch (err) {}

      // the daily media cleanup only ran a day after it was turned on, the
      // hourly one replaces it; the daily one stops only once the hourly runs
      let hourly = false;
      try {
        await this._temporalService.client
          ?.getRawClient()
          ?.workflow?.start('mediaCleanupWorkflowV2', {
            workflowId: 'media-cleanup-workflow-v2',
            taskQueue: 'main',
          });
        hourly = true;
      } catch (err) {
        hourly = err instanceof WorkflowExecutionAlreadyStartedError;
        if (!hourly) {
          console.error(
            'Could not start media-cleanup-workflow-v2:',
            (err as Error)?.message
          );
        }
      }

      if (hourly) {
        try {
          await this._temporalService.client
            ?.getRawClient()
            ?.workflow?.getHandle('media-cleanup-workflow')
            .terminate('replaced by media-cleanup-workflow-v2');
        } catch (err) {}
      }
    }
  }
}

@Global()
@Module({
  imports: [],
  controllers: [],
  providers: [InfiniteWorkflowRegister],
  get exports() {
    return this.providers;
  },
})
export class InfiniteWorkflowRegisterModule {}
