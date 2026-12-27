import { Controller, Get, Req } from '@nestjs/common';

import { AppRequest } from './types';

@Controller('workspace')
export class WorkspaceController {
  /** 占位受保护路由：仅用于验证全局默认拒绝机制，不承载业务，域二不得复用该路径。 */
  @Get('summary')
  summary(@Req() req: AppRequest): { workspace: unknown } {
    return { workspace: req.workspace };
  }
}
