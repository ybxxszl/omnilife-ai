import { Controller, Get } from '@nestjs/common';

import { ToolsService } from './tools.service';

/** 工具清单（REQ-20261231-tools，D-058）：需登录；返回已注册工具与全局 enabled 开关，不含任何密钥或上游配置。 */
@Controller('tools')
export class ToolsController {
  constructor(private readonly tools: ToolsService) {}

  @Get()
  list(): unknown {
    return this.tools.listTools();
  }
}
