import { Controller, Get, Query, Req } from '@nestjs/common';

import { requireWorkspace } from '../auth/require-workspace';
import { AppRequest } from '../types';
import { JobsService } from './jobs.service';

/** 后台任务只读 API（D-054）：需登录、按当前空间隔离；不提供写接口（手动触发与重试在 P5）。 */
@Controller('jobs')
export class JobsController {
  constructor(private readonly jobs: JobsService) {}

  @Get()
  list(@Req() req: AppRequest): Promise<unknown> {
    return this.jobs.listJobs(requireWorkspace(req).id);
  }

  @Get('runs')
  runs(@Req() req: AppRequest, @Query() query: Record<string, unknown>): Promise<unknown> {
    return this.jobs.listRuns(requireWorkspace(req).id, query ?? {});
  }
}
