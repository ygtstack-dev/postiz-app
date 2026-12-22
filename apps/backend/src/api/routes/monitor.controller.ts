import { Controller, Get, HttpException, Param, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Response } from 'express';
import { MonitorService } from '@gitroom/nestjs-libraries/services/monitor.service';

@ApiTags('Monitor')
@Controller('/monitor')
export class MonitorController {
  constructor(private _monitorService: MonitorService) {}

  @Get('/health')
  async getHealth(@Res({ passthrough: true }) res: Response) {
    const health = await this._monitorService.health();
    res.status(health.status === 'ok' ? 200 : 503);
    return health;
  }

  @Get('/queue/:name')
  async getMessagesGroup(@Param('name') name: string) {
    const healthy = await this._monitorService.queue(name);
    if (healthy === null) {
      throw new HttpException(
        { status: 'error', message: `There is no queue ${name}.` },
        404
      );
    }
    if (!healthy) {
      throw new HttpException(
        { status: 'error', message: `Queue ${name} has no worker.` },
        503
      );
    }

    return {
      status: 'success',
      message: `Queue ${name} is healthy.`,
    };
  }
}
