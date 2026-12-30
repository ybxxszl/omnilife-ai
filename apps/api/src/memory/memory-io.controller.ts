import { Body, Controller, Get, HttpCode, Post, Req } from '@nestjs/common';

import { requireWorkspace } from '../auth/require-workspace';
import { AppRequest } from '../types';
import { MemoryIoService } from './memory-io.service';

/** 记忆 Markdown 导入导出（REQ-20261230-memory-io，D-055）：需登录、按当前空间隔离。 */
@Controller('memory')
export class MemoryIoController {
  constructor(private readonly memoryIo: MemoryIoService) {}

  /** 只读预演：扫描源目录并返回将创建/跳过/忽略的报告，不写库。 */
  @Post('import/dry-run')
  @HttpCode(200)
  dryRunImport(@Req() req: AppRequest, @Body() body: unknown): Promise<unknown> {
    return this.memoryIo.dryRunImport(requireWorkspace(req).id, body);
  }

  /** 执行导入：幂等写入（已存在跳过，不覆盖人工内容），返回与预演同结构的报告。 */
  @Post('import')
  @HttpCode(200)
  executeImport(@Req() req: AppRequest, @Body() body: unknown): Promise<unknown> {
    return this.memoryIo.executeImport(requireWorkspace(req).id, body);
  }

  /** 导出：返回 openclaw 兼容目录布局的文件列表与内容，不改变数据库。 */
  @Get('export')
  exportWorkspace(@Req() req: AppRequest): Promise<unknown> {
    return this.memoryIo.exportWorkspace(requireWorkspace(req).id);
  }
}
