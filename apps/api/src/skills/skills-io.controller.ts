import { Body, Controller, HttpCode, Post, Req } from '@nestjs/common';

import { requireWorkspace } from '../auth/require-workspace';
import { AppRequest } from '../types';
import { SkillsIoService } from './skills-io.service';

/** 技能导入（REQ-20261231-skills，D-057）：需登录、按当前空间隔离，沿用记忆导入的源目录白名单扫描。 */
@Controller('skills')
export class SkillsIoController {
  constructor(private readonly skillsIo: SkillsIoService) {}

  /** 只读预演：扫描源目录并返回将创建/跳过/忽略的报告，不写库。 */
  @Post('import/dry-run')
  @HttpCode(200)
  dryRunImport(@Req() req: AppRequest, @Body() body: unknown): Promise<unknown> {
    return this.skillsIo.dryRunImport(requireWorkspace(req).id, body);
  }

  /** 执行导入：幂等写入（已存在跳过，不覆盖人工内容），返回与预演同结构的报告。 */
  @Post('import')
  @HttpCode(200)
  executeImport(@Req() req: AppRequest, @Body() body: unknown): Promise<unknown> {
    return this.skillsIo.executeImport(requireWorkspace(req).id, body);
  }
}
