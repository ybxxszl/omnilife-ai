import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query, Req } from '@nestjs/common';

import { requireWorkspace } from '../auth/require-workspace';
import { AppRequest } from '../types';
import { ScheduledTasksService } from './scheduled-tasks.service';

/** 定时任务 API（D-063）：需登录、按当前空间隔离、写接口经全局 Origin 守卫。 */
@Controller('scheduled-tasks')
export class ScheduledTasksController {
  constructor(private readonly tasks: ScheduledTasksService) {}

  @Get()
  list(@Req() req: AppRequest): Promise<unknown> {
    return this.tasks.listTasks(requireWorkspace(req).id);
  }

  @Post()
  create(@Req() req: AppRequest, @Body() body: unknown): Promise<unknown> {
    return this.tasks.createTask(requireWorkspace(req).id, body);
  }

  @Get(':id/runs')
  runs(
    @Req() req: AppRequest,
    @Param('id') id: string,
    @Query() query: Record<string, unknown>,
  ): Promise<unknown> {
    return this.tasks.listRuns(requireWorkspace(req).id, id, query ?? {});
  }

  /** 手动触发（同时作为失败后的重试入口）：立即执行一次，同步返回执行记录与任务最新状态。 */
  @Post(':id/run')
  @HttpCode(200)
  run(@Req() req: AppRequest, @Param('id') id: string): Promise<unknown> {
    return this.tasks.runTask(requireWorkspace(req).id, id);
  }

  @Patch(':id')
  update(@Req() req: AppRequest, @Param('id') id: string, @Body() body: unknown): Promise<unknown> {
    return this.tasks.updateTask(requireWorkspace(req).id, id, body);
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Req() req: AppRequest, @Param('id') id: string): Promise<void> {
    await this.tasks.deleteTask(requireWorkspace(req).id, id);
  }
}
