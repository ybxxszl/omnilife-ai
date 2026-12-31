import { Controller, Get, Req } from '@nestjs/common';

import { requireWorkspace } from '../auth/require-workspace';
import { AppRequest } from '../types';
import { ToolsService } from './tools.service';

/** 工具清单（REQ-20261231-tools，D-058）：需登录；返回已注册工具与全局 enabled 开关，不含任何密钥或上游配置。 */
@Controller('tools')
export class ToolsController {
  constructor(private readonly tools: ToolsService) {}

  @Get()
  list(): unknown {
    return this.tools.listTools();
  }

  /** 当前空间可注册工具清单（内置 + 已启用 MCP 服务的外部工具，供平台管理勾选授权；REQ-20261231-manage-console，D-061）。 */
  @Get('registered')
  listRegistered(@Req() req: AppRequest): Promise<unknown> {
    return this.tools.listRegisteredTools(requireWorkspace(req).id);
  }
}
