import { Controller, Get, Req } from '@nestjs/common';

import { requireWorkspace } from '../auth/require-workspace';
import { AppRequest } from '../types';
import { AgentService } from './agent.service';

@Controller('agents')
export class AgentController {
  constructor(private readonly agents: AgentService) {}

  /** 当前空间的启用助手列表（需登录；不含人格正文）。 */
  @Get()
  list(@Req() req: AppRequest): Promise<unknown> {
    return this.agents.listAgents(requireWorkspace(req).id);
  }
}
