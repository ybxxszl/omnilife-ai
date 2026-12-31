import { Body, Controller, Get, Param, Patch, Req } from '@nestjs/common';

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

  /** 按助手工具授权策略（D-058）：返回当前策略与生效工具名；不存在或他空间 404。 */
  @Get(':id/tool-policy')
  getToolPolicy(@Req() req: AppRequest, @Param('id') id: string): Promise<unknown> {
    return this.tools.getToolPolicy(requireWorkspace(req).id, id);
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
}
