import { Body, Controller, Delete, Get, HttpCode, Post, Put, Req } from '@nestjs/common';

import { requireWorkspace } from '../auth/require-workspace';
import { AppRequest } from '../types';
import { ModelConfigService } from './model-config.service';

@Controller('model-config')
export class ModelConfigController {
  constructor(private readonly modelConfig: ModelConfigService) {}

  @Get()
  get(@Req() req: AppRequest): Promise<unknown> {
    return this.modelConfig.getView(requireWorkspace(req).id);
  }

  @Put()
  save(@Req() req: AppRequest, @Body() body: unknown): Promise<unknown> {
    return this.modelConfig.save(requireWorkspace(req).id, body);
  }

  @Delete()
  @HttpCode(204)
  async remove(@Req() req: AppRequest): Promise<void> {
    await this.modelConfig.remove(requireWorkspace(req).id);
  }

  @Post('test')
  @HttpCode(200)
  test(@Req() req: AppRequest): Promise<unknown> {
    return this.modelConfig.testConnection(requireWorkspace(req).id);
  }
}
