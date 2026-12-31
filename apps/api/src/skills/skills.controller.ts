import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query, Req } from '@nestjs/common';

import { requireWorkspace } from '../auth/require-workspace';
import { AppRequest } from '../types';
import { SkillsService } from './skills.service';

/** 技能 API（REQ-20261231-skills，D-057）：需登录、按当前空间隔离、写接口经全局 Origin 守卫。 */
@Controller('skills')
export class SkillsController {
  constructor(private readonly skills: SkillsService) {}

  @Get()
  listSkills(@Req() req: AppRequest, @Query() query: Record<string, unknown>): Promise<unknown> {
    return this.skills.listSkills(requireWorkspace(req).id, query ?? {});
  }

  /** 按需读取完整正文与附件清单。 */
  @Get(':id')
  getSkill(@Req() req: AppRequest, @Param('id') id: string): Promise<unknown> {
    return this.skills.getSkill(requireWorkspace(req).id, id);
  }

  @Post()
  createSkill(@Req() req: AppRequest, @Body() body: unknown): Promise<unknown> {
    return this.skills.createSkill(requireWorkspace(req).id, body);
  }

  @Patch(':id')
  updateSkill(@Req() req: AppRequest, @Param('id') id: string, @Body() body: unknown): Promise<unknown> {
    return this.skills.updateSkill(requireWorkspace(req).id, id, body);
  }

  @Delete(':id')
  @HttpCode(204)
  async deleteSkill(@Req() req: AppRequest, @Param('id') id: string): Promise<void> {
    await this.skills.deleteSkill(requireWorkspace(req).id, id);
  }
}
