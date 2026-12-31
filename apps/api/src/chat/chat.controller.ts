import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query, Req, Res } from '@nestjs/common';

import { requireWorkspace } from '../auth/require-workspace';
import { AppRequest } from '../types';
import { ChatService } from './chat.service';

interface StreamResponseLike {
  status(code: number): unknown;
  setHeader(name: string, value: string): unknown;
  flushHeaders?(): void;
  write(chunk: string): boolean;
  end(): void;
  readonly writableEnded?: boolean;
  readonly destroyed?: boolean;
  readonly writable?: boolean;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
}

@Controller()
export class ChatController {
  constructor(private readonly chat: ChatService) {}

  /** 模型服务是否已配置（D-031）：仅返回布尔值，需登录。 */
  @Get('chat/status')
  status(): { modelConfigured: boolean } {
    return this.chat.getStatus();
  }

  @Get('conversations')
  list(@Req() req: AppRequest, @Query('agentId') agentId?: unknown): Promise<unknown> {
    return this.chat.listConversations(requireWorkspace(req).id, agentId);
  }

  @Post('conversations')
  create(@Req() req: AppRequest, @Body() body: unknown): Promise<unknown> {
    return this.chat.createConversation(requireWorkspace(req).id, body);
  }

  /** 导出全部会话（D-062）：需登录、按当前空间隔离；声明在 `:id` 路由之前避免被吞掉。 */
  @Get('conversations/export')
  exportAll(@Req() req: AppRequest): Promise<unknown> {
    return this.chat.exportAllConversations(requireWorkspace(req).id);
  }

  /** 导出单个会话为 Markdown（D-062）：不存在或他空间 404。 */
  @Get('conversations/:id/export')
  exportOne(@Req() req: AppRequest, @Param('id') id: string): Promise<unknown> {
    return this.chat.exportConversation(requireWorkspace(req).id, id);
  }

  @Get('conversations/:id')
  detail(@Req() req: AppRequest, @Param('id') id: string): Promise<unknown> {
    return this.chat.getConversation(requireWorkspace(req).id, id);
  }

  @Patch('conversations/:id')
  rename(@Req() req: AppRequest, @Param('id') id: string, @Body() body: unknown): Promise<unknown> {
    return this.chat.renameConversation(requireWorkspace(req).id, id, body);
  }

  @Delete('conversations/:id')
  @HttpCode(204)
  async remove(@Req() req: AppRequest, @Param('id') id: string): Promise<void> {
    await this.chat.deleteConversation(requireWorkspace(req).id, id);
  }

  /** 提交写入工具确认决定（D-059）：approve / deny；需登录且经全局 Origin 守卫。 */
  @Post('conversations/:id/tool-confirmations/:confirmationId')
  @HttpCode(200)
  decideToolConfirmation(
    @Req() req: AppRequest,
    @Param('id') id: string,
    @Param('confirmationId') confirmationId: string,
    @Body() body: unknown,
  ): Promise<unknown> {
    return this.chat.decideToolConfirmation(requireWorkspace(req).id, id, confirmationId, body);
  }

  /** 发送消息：SSE 流式返回（D-023）；建流前的校验/状态错误仍走普通 JSON 错误体。 */
  @Post('conversations/:id/messages')
  async sendMessage(
    @Req() req: AppRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res() res: StreamResponseLike,
  ): Promise<void> {
    const workspaceId = requireWorkspace(req).id;
    const controller = new AbortController();
    let started = false;

    // 客户端断开后 writableEnded 在 end() 前仍可能为 false，需同时看 destroyed/writable 再写；
    // 但 close 事件本身意味着连接已断开：只要不是我们正常 end 的（writableEnded=false）就中止上游
    const isOpen = (): boolean => !res.writableEnded && !res.destroyed && res.writable !== false;
    const abortIfOpen = (): void => {
      if (!res.writableEnded) controller.abort();
    };
    res.on('close', abortIfOpen);
    res.on('error', abortIfOpen);

    const write = (event: string, data: unknown): void => {
      if (isOpen()) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    try {
      await this.chat.streamReply(workspaceId, id, body, controller.signal, {
        start: () => {
          if (!isOpen()) {
            controller.abort();
            return;
          }
          started = true;
          res.status(200);
          res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
          // no-transform：同源 rewrite 后的 Next compression 中间件会据此跳过本响应；
          // 否则 gzip 会把小 chunk 缓冲到响应结束才吐出，浏览器端看不到逐段增量（踩坑 #15）
          res.setHeader('Cache-Control', 'no-cache, no-transform');
          res.setHeader('X-Accel-Buffering', 'no');
          res.setHeader('Connection', 'keep-alive');
          res.flushHeaders?.();
        },
        delta: (text) => write('delta', { text }),
        toolCall: (payload) => write('tool_call', payload),
        toolConfirmation: (payload) => write('tool_confirmation', payload),
        toolResult: (payload) => write('tool_result', payload),
        done: (payload) => write('done', payload),
        error: (payload) => write('error', payload),
      });
    } finally {
      if (started && isOpen()) res.end();
    }
  }
}
