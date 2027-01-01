import { Controller, Get, HttpCode, Param, Post, Query, Req } from '@nestjs/common';

import { requireWorkspace } from '../auth/require-workspace';
import { AppRequest } from '../types';
import { JobsService } from './jobs.service';

/** 后台任务 API（D-054 / D-063）：需登录、按当前空间隔离；仅内置每日自动填充支持手动触发。 */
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

  /** 内置任务手动触发（D-063）：仅 daily_autofill 允许，memory_extract 等其余类型 400。 */
  @Post(':type/run')
  @HttpCode(200)
  run(@Req() req: AppRequest, @Param('type') type: string): Promise<unknown> {
    return this.jobs.runBuiltInJob(requireWorkspace(req).id, type);
  }
}
