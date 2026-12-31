import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Req } from '@nestjs/common';

import { requireWorkspace } from '../auth/require-workspace';
import { AppRequest } from '../types';
import { McpService } from './mcp.service';

/** MCP 服务配置与探测（REQ-20261231-mcp，D-060）：需登录、按当前空间隔离、写接口经全局 Origin 守卫；令牌只写不读。 */
@Controller('mcp-servers')
export class McpController {
  constructor(private readonly mcp: McpService) {}

  @Get()
  list(@Req() req: AppRequest): Promise<unknown> {
    return this.mcp.listServers(requireWorkspace(req).id);
  }

  @Post()
  create(@Req() req: AppRequest, @Body() body: unknown): Promise<unknown> {
    return this.mcp.createServer(requireWorkspace(req).id, body);
  }

  @Patch(':id')
  update(@Req() req: AppRequest, @Param('id') id: string, @Body() body: unknown): Promise<unknown> {
    return this.mcp.updateServer(requireWorkspace(req).id, id, body);
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Req() req: AppRequest, @Param('id') id: string): Promise<void> {
    await this.mcp.deleteServer(requireWorkspace(req).id, id);
  }

  /** 实时探测远程 MCP 服务并返回命名空间工具清单。 */
  @Get(':id/tools')
  probe(@Req() req: AppRequest, @Param('id') id: string): Promise<unknown> {
    return this.mcp.probeServer(requireWorkspace(req).id, id);
  }
}
