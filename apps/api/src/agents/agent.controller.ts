import { Body, Controller, Get, Param, Patch, Post, Req } from '@nestjs/common';

import { requireWorkspace } from '../auth/require-workspace';
import { ToolsService } from '../tools/tools.service';
import { AppRequest } from '../types';
import { AgentService } from './agent.service';

@Controller('agents')
export class AgentController {
  constructor(
    private readonly agents: AgentService,
    private readonly tools: ToolsService,
  ) {}

  /** 当前空间的启用助手列表（需登录；不含人格正文）。 */
  @Get()
  list(@Req() req: AppRequest): Promise<unknown> {
    return this.agents.listAgents(requireWorkspace(req).id);
  }

  /** 平台管理列表：含停用助手，不含人格正文（REQ-20261231-manage-console，D-061）。 */
  @Get('manage')
  listManage(@Req() req: AppRequest): Promise<unknown> {
    return this.agents.listManageAgents(requireWorkspace(req).id);
  }

  /** 按助手工具授权策略（D-058）：返回当前策略与生效工具名；不存在或他空间 404。 */
  @Get(':id/tool-policy')
  getToolPolicy(@Req() req: AppRequest, @Param('id') id: string): Promise<unknown> {
    return this.tools.getToolPolicy(requireWorkspace(req).id, id);
  }

  /** 助手详情：含人格三段（编辑用）；不存在或他空间 404。 */
  @Get(':id')
  getOne(@Req() req: AppRequest, @Param('id') id: string): Promise<unknown> {
    return this.agents.getAgent(requireWorkspace(req).id, id);
  }

  /** 创建自定义助手：非法入参或 slug 重复 400，非法 Origin 由全局守卫 403。 */
  @Post()
  create(@Req() req: AppRequest, @Body() body: unknown): Promise<unknown> {
    return this.agents.createAgent(requireWorkspace(req).id, body);
  }

  /** 更新按助手工具授权策略：空体或非法 400，不存在或他空间 404，非法 Origin 由全局守卫 403。 */
  @Patch(':id/tool-policy')
  updateToolPolicy(
    @Req() req: AppRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<unknown> {
    return this.tools.updateToolPolicy(requireWorkspace(req).id, id, body);
  }

  /** 部分更新助手：不可改字段或空体 400，默认助手停用 400，不存在或他空间 404。 */
  @Patch(':id')
  update(@Req() req: AppRequest, @Param('id') id: string, @Body() body: unknown): Promise<unknown> {
    return this.agents.updateAgent(requireWorkspace(req).id, id, body);
  }
}
