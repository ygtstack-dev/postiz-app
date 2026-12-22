import { Injectable } from '@nestjs/common';
import { statfs } from 'fs/promises';
import { dirname, resolve } from 'path';
import { TemporalService } from 'nestjs-temporal-core';
import { PostsService } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.service';
import { socialIntegrationList } from '@gitroom/nestjs-libraries/integrations/integration.manager';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import { emailQueues } from '@gitroom/nestjs-libraries/temporal/email.queues';
import { KEEP_FREE } from '@gitroom/nestjs-libraries/upload/chunked.upload';

const CHECK_TIMEOUT = 5000;
const KEEP_RESULT = 15_000;
// a platform can take long to process a video, the post waits until it did
const OVERDUE_HOURS = 2;

type Check = 'ok' | 'error';

@Injectable()
export class MonitorService {
  private _kept: Record<string, { at: number; result: Promise<any> }> = {};

  constructor(
    private _postsService: PostsService,
    private _temporalService: TemporalService
  ) {}

  // Anyone can ask: it tells which part fails and never why
  health() {
    return this.keep('health', () => this.look());
  }

  // Whether a worker takes the jobs of a queue, null for a queue there is not
  async queue(name: string) {
    const queues = [
      'main',
      ...socialIntegrationList.map((p) => p.identifier.split('-')[0]),
      ...Object.values(emailQueues).map((p) => p.taskQueue),
    ];
    if (!queues.includes(name)) {
      return null;
    }
    return (
      (await this.keep(`queue ${name}`, () =>
        this.check(`queue ${name}`, this.hasWorker(name))
      )) === 'ok'
    );
  }

  // One look answers all the requests of a few seconds
  private keep<T>(name: string, look: () => Promise<T>): Promise<T> {
    if (!(Date.now() - this._kept[name]?.at <= KEEP_RESULT)) {
      this._kept[name] = { at: Date.now(), result: look() };
    }
    return this._kept[name].result;
  }

  private async look() {
    const overdue = this._postsService.countOverduePosts(OVERDUE_HOURS);
    const [database, redis, workers, disk, posts] = await Promise.all([
      this.check(
        'database',
        overdue.then(() => true)
      ),
      this.check(
        'redis',
        // without a Redis the process keeps the values itself
        ioRedis.ping ? ioRedis.ping().then(() => true) : Promise.resolve(true)
      ),
      this.check('workers', this.hasWorker('main')),
      this.check('disk', this.hasDiskSpace()),
      this.check(
        'posts',
        overdue.then((count) => count === 0)
      ),
    ]);
    const checks = { database, redis, workers, disk, posts };

    return {
      status: Object.values(checks).includes('error')
        ? ('error' as const)
        : ('ok' as const),
      checks,
    };
  }

  private async check(name: string, result: Promise<boolean>): Promise<Check> {
    let timeout: NodeJS.Timeout;
    try {
      const healthy = await Promise.race([
        result,
        new Promise<never>((_, reject) => {
          timeout = setTimeout(
            () => reject(new Error('No answer in time')),
            CHECK_TIMEOUT
          );
        }),
      ]);
      return healthy ? 'ok' : 'error';
    } catch (err) {
      console.error(`Health check of ${name} failed:`, (err as Error)?.message);
      return 'error';
    } finally {
      clearTimeout(timeout!);
    }
  }

  private async hasWorker(queue: string) {
    const answer = await this._temporalService.client
      .getRawClient()
      ?.workflowService.describeTaskQueue({
        namespace: process.env.TEMPORAL_NAMESPACE || 'default',
        taskQueue: { name: queue },
        // the activities, every queue has them
        taskQueueType: 2,
      });
    return !!answer?.pollers?.length;
  }

  private async hasDiskSpace() {
    if ((process.env.STORAGE_PROVIDER || 'local') !== 'local') {
      return true;
    }
    return (
      (await this.freeSpace(resolve(process.env.UPLOAD_DIRECTORY || '.'))) >=
      KEEP_FREE
    );
  }

  // the first upload makes the folder, until then its parent has the disk
  private async freeSpace(path: string): Promise<number> {
    try {
      const { bavail, bsize } = await statfs(path);
      return bavail * bsize;
    } catch (err) {
      if ((err as any)?.code !== 'ENOENT' || path === dirname(path)) {
        throw err;
      }
      return this.freeSpace(dirname(path));
    }
  }
}
