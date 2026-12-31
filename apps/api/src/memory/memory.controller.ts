import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, Query, Req } from '@nestjs/common';

import { requireWorkspace } from '../auth/require-workspace';
import { AppRequest } from '../types';
import { MemoryService } from './memory.service';

@Controller('memory')
export class MemoryController {
  constructor(private readonly memory: MemoryService) {}

  // ---------- 记忆条目 ----------

  @Get('entries')
  listEntries(@Req() req: AppRequest, @Query() query: Record<string, unknown>): Promise<unknown> {
    return this.memory.listEntries(requireWorkspace(req).id, query ?? {});
  }

  @Post('entries')
  createEntry(@Req() req: AppRequest, @Body() body: unknown): Promise<unknown> {
    return this.memory.createEntry(requireWorkspace(req).id, body);
  }

  @Patch('entries/:id')
  updateEntry(@Req() req: AppRequest, @Param('id') id: string, @Body() body: unknown): Promise<unknown> {
    return this.memory.updateEntry(requireWorkspace(req).id, id, body);
  }

  @Delete('entries/:id')
  @HttpCode(204)
  async deleteEntry(@Req() req: AppRequest, @Param('id') id: string): Promise<void> {
    await this.memory.deleteEntry(requireWorkspace(req).id, id);
  }

  // ---------- 记忆文档 ----------

  @Get('documents')
  listDocuments(@Req() req: AppRequest, @Query() query: Record<string, unknown>): Promise<unknown> {
    return this.memory.listDocuments(requireWorkspace(req).id, query ?? {});
  }

  @Post('documents')
  createDocument(@Req() req: AppRequest, @Body() body: unknown): Promise<unknown> {
    return this.memory.createDocument(requireWorkspace(req).id, body);
  }

  @Patch('documents/:id')
  updateDocument(@Req() req: AppRequest, @Param('id') id: string, @Body() body: unknown): Promise<unknown> {
    return this.memory.updateDocument(requireWorkspace(req).id, id, body);
  }

  @Delete('documents/:id')
  @HttpCode(204)
  async deleteDocument(@Req() req: AppRequest, @Param('id') id: string): Promise<void> {
    await this.memory.deleteDocument(requireWorkspace(req).id, id);
  }

  // ---------- 每日日记（只追加，无覆盖接口） ----------

  @Get('daily-notes')
  listDailyNotes(@Req() req: AppRequest, @Query() query: Record<string, unknown>): Promise<unknown> {
    return this.memory.listDailyNotes(requireWorkspace(req).id, query ?? {});
  }

  @Post('daily-notes/append')
  appendDailyNote(@Req() req: AppRequest, @Body() body: unknown): Promise<unknown> {
    return this.memory.appendDailyNote(requireWorkspace(req).id, body);
  }

  // ---------- 知识库页面 ----------

  @Get('knowledge-pages')
  listKnowledgePages(@Req() req: AppRequest, @Query() query: Record<string, unknown>): Promise<unknown> {
    return this.memory.listKnowledgePages(requireWorkspace(req).id, query ?? {});
  }

  @Post('knowledge-pages')
  createKnowledgePage(@Req() req: AppRequest, @Body() body: unknown): Promise<unknown> {
    return this.memory.createKnowledgePage(requireWorkspace(req).id, body);
  }

  @Patch('knowledge-pages/:id')
  updateKnowledgePage(
    @Req() req: AppRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<unknown> {
    return this.memory.updateKnowledgePage(requireWorkspace(req).id, id, body);
  }

  @Delete('knowledge-pages/:id')
  @HttpCode(204)
  async deleteKnowledgePage(@Req() req: AppRequest, @Param('id') id: string): Promise<void> {
    await this.memory.deleteKnowledgePage(requireWorkspace(req).id, id);
  }

  // ---------- 用户画像（D-062） ----------

  @Get('profile')
  getUserProfile(@Req() req: AppRequest): Promise<unknown> {
    return this.memory.getUserProfile(requireWorkspace(req).id);
  }

  /** 更新用户画像：需登录、按空间隔离、写接口经全局 Origin 守卫。 */
  @Put('profile')
  updateUserProfile(@Req() req: AppRequest, @Body() body: unknown): Promise<unknown> {
    return this.memory.updateUserProfile(requireWorkspace(req).id, body);
  }
}
