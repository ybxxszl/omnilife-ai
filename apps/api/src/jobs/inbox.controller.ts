import { Body, Controller, Delete, Get, HttpCode, Param, Post, Query, Req } from '@nestjs/common';

import { requireWorkspace } from '../auth/require-workspace';
import { AppRequest } from '../types';
import { InboxService } from './inbox.service';

/** 站内收件箱 API（D-063、D-065、D-066）：需登录、按当前空间隔离；静态路由声明在 `:id` 之前。 */
@Controller('inbox')
export class InboxController {
  constructor(private readonly inbox: InboxService) {}

  @Get()
  list(@Req() req: AppRequest, @Query() query: Record<string, unknown>): Promise<unknown> {
    return this.inbox.list(requireWorkspace(req).id, query ?? {});
  }

  @Get('unread-count')
  unreadCount(@Req() req: AppRequest): Promise<unknown> {
    return this.inbox.unreadCount(requireWorkspace(req).id);
  }

  @Get('export')
  exportItems(@Req() req: AppRequest, @Query() query: Record<string, unknown>): Promise<unknown> {
    return this.inbox.exportItems(requireWorkspace(req).id, query ?? {});
  }

  @Post('read-all')
  @HttpCode(200)
  readAll(@Req() req: AppRequest): Promise<unknown> {
    return this.inbox.markAllRead(requireWorkspace(req).id);
  }

  @Post('bulk-delete')
  @HttpCode(200)
  bulkDelete(@Req() req: AppRequest, @Body() body: unknown): Promise<unknown> {
    return this.inbox.bulkRemove(requireWorkspace(req).id, body);
  }

  @Post('clear')
  @HttpCode(200)
  clear(@Req() req: AppRequest): Promise<unknown> {
    return this.inbox.clear(requireWorkspace(req).id);
  }

  @Post(':id/read')
  @HttpCode(200)
  read(@Req() req: AppRequest, @Param('id') id: string): Promise<unknown> {
    return this.inbox.markRead(requireWorkspace(req).id, id);
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Req() req: AppRequest, @Param('id') id: string): Promise<void> {
    await this.inbox.remove(requireWorkspace(req).id, id);
  }
}
