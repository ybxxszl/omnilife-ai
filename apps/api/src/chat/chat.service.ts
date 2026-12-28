import { Inject, Injectable } from '@nestjs/common';
import { Conversation, Message } from '@prisma/client';

import { AppConfig } from '../config';
import { ErrorCodes, generationInProgress, modelNotConfigured, notFound, validationError } from '../errors';
import { PrismaService } from '../prisma.service';
import { APP_CONFIG } from '../tokens';
import {
  DEFAULT_CONVERSATION_TITLE,
  deriveConversationTitle,
  validateConversationTitle,
  validateMessageContent,
} from './chat-input';
import { ChatAbortedError, streamChatCompletion, UpstreamError } from './upstream';

export interface ConversationView {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
}

export interface MessageView {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
}

/** 流式回复写出回调：start 之前的异常以普通 JSON 错误返回，start 之后只能通过 error 事件表达。 */
export interface StreamHandlers {
  start(): void;
  delta(text: string): void;
  done(payload: { message: MessageView; conversation: ConversationView }): void;
  error(payload: { code: string; message: string }): void;
}

function toConversationView(row: Conversation): ConversationView {
  return {
    id: row.id,
    title: row.title,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toMessageView(row: Message): MessageView {
  return {
    id: row.id,
    role: row.role,
    content: row.content,
    createdAt: row.createdAt.toISOString(),
  };
}

@Injectable()
export class ChatService {
  /** 同一会话同时只允许一个进行中的生成（D-025）：单进程内存集合，结束/异常时释放。 */
  private readonly activeGenerations = new Set<string>();

  constructor(
    private readonly prisma: PrismaService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** 模型服务是否已通过环境变量配置（D-031）；只返回布尔值，不暴露配置内容。 */
  getStatus(): { modelConfigured: boolean } {
    return { modelConfigured: this.config.modelSettings !== null };
  }

  async listConversations(workspaceId: string): Promise<{ conversations: ConversationView[] }> {
    const rows = await this.prisma.conversation.findMany({
      where: { workspaceId },
      orderBy: [{ updatedAt: 'desc' }, { createdAt: 'desc' }],
    });
    return { conversations: rows.map(toConversationView) };
  }

  async createConversation(workspaceId: string, body: unknown): Promise<{ conversation: ConversationView }> {
    const payload = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
    let title = DEFAULT_CONVERSATION_TITLE;
    if (payload.title !== undefined) {
      const valid = validateConversationTitle(payload.title);
      if (!valid) throw validationError();
      title = valid;
    }
    const row = await this.prisma.conversation.create({ data: { workspaceId, title } });
    return { conversation: toConversationView(row) };
  }

  async getConversation(
    workspaceId: string,
    id: string,
  ): Promise<{ conversation: ConversationView; messages: MessageView[] }> {
    const conversation = await this.findOwned(workspaceId, id);
    const messages = await this.prisma.message.findMany({
      where: { conversationId: conversation.id, workspaceId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return { conversation: toConversationView(conversation), messages: messages.map(toMessageView) };
  }

  async renameConversation(
    workspaceId: string,
    id: string,
    body: unknown,
  ): Promise<{ conversation: ConversationView }> {
    const payload = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
    const title = validateConversationTitle(payload.title);
    if (!title) throw validationError();
    const updated = await this.prisma.conversation.updateMany({ where: { id, workspaceId }, data: { title } });
    if (updated.count === 0) throw notFound();
    const conversation = await this.findOwned(workspaceId, id);
    return { conversation: toConversationView(conversation) };
  }

  async deleteConversation(workspaceId: string, id: string): Promise<void> {
    const deleted = await this.prisma.conversation.deleteMany({ where: { id, workspaceId } });
    if (deleted.count === 0) throw notFound();
  }

  /**
   * 发送消息并流式生成回复（D-023 / D-025 / D-026 / D-028）：
   * 预检与校验在建流前完成（异常走普通 JSON 错误体）；用户消息先落库，assistant 消息在流结束后一次性落库；
   * 上游失败/超时/客户端中止时保留已生成的非空部分。
   */
  async streamReply(
    workspaceId: string,
    conversationId: string,
    body: unknown,
    signal: AbortSignal,
    handlers: StreamHandlers,
  ): Promise<void> {
    const payload = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
    const content = validateMessageContent(payload.content);
    if (!content) throw validationError();

    const runtime = this.config.modelSettings;
    if (!runtime) throw modelNotConfigured();
    const conversation = await this.findOwned(workspaceId, conversationId);
    if (this.activeGenerations.has(conversation.id)) throw generationInProgress();
    this.activeGenerations.add(conversation.id);

    try {
      const userCreatedAt = new Date();
      const userCount = await this.prisma.message.count({
        where: { conversationId: conversation.id, workspaceId, role: 'user' },
      });
      await this.prisma.$transaction(async (tx) => {
        await tx.message.create({
          data: { conversationId: conversation.id, workspaceId, role: 'user', content, createdAt: userCreatedAt },
        });
        const update: { updatedAt: Date; title?: string } = { updatedAt: userCreatedAt };
        if (userCount === 0 && conversation.title === DEFAULT_CONVERSATION_TITLE) {
          update.title = deriveConversationTitle(content);
        }
        await tx.conversation.update({ where: { id: conversation.id }, data: update });
      });

      const history = await this.prisma.message.findMany({
        where: { conversationId: conversation.id, workspaceId },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: { role: true, content: true },
      });

      handlers.start();

      let assistantText = '';
      let upstreamFailure: { code: string; message: string } | null = null;
      let aborted = signal.aborted;
      try {
        for await (const delta of streamChatCompletion({
          baseUrl: runtime.baseUrl,
          apiKey: runtime.apiKey,
          model: runtime.model,
          messages: history.map((message) => ({ role: message.role, content: message.content })),
          signal,
        })) {
          assistantText += delta;
          handlers.delta(delta);
        }
      } catch (error) {
        if (error instanceof ChatAbortedError) {
          aborted = true;
        } else if (error instanceof UpstreamError) {
          upstreamFailure = { code: ErrorCodes.UPSTREAM_ERROR, message: error.message };
        } else {
          const name = error instanceof Error ? error.name : 'UnknownError';
          console.error(`[api] 模型流式生成异常 ${name}`);
          upstreamFailure = { code: ErrorCodes.UPSTREAM_ERROR, message: '模型服务调用失败' };
        }
      }
      if (signal.aborted) aborted = true;

      const assistantCreatedAt = new Date(Math.max(Date.now(), userCreatedAt.getTime() + 1));
      let saved: Message | null = null;
      if (assistantText.length > 0) {
        try {
          saved = await this.prisma.message.create({
            data: {
              conversationId: conversation.id,
              workspaceId,
              role: 'assistant',
              content: assistantText,
              createdAt: assistantCreatedAt,
            },
          });
        } catch (error) {
          const name = error instanceof Error ? error.name : 'UnknownError';
          console.error(`[api] 保存助手消息失败 ${name}`);
          if (!aborted) handlers.error({ code: ErrorCodes.INTERNAL_ERROR, message: '保存回复失败' });
          return;
        }
      }

      if (aborted) {
        // 客户端已断开：保留已生成部分（若有），不再写事件
        if (saved) await this.touchConversation(conversation.id, assistantCreatedAt).catch(() => undefined);
        return;
      }

      if (upstreamFailure) {
        if (saved) await this.touchConversation(conversation.id, assistantCreatedAt).catch(() => undefined);
        handlers.error(upstreamFailure);
        return;
      }

      if (!saved) {
        handlers.error({ code: ErrorCodes.UPSTREAM_ERROR, message: '模型服务未返回内容' });
        return;
      }

      try {
        const updated = await this.touchConversation(conversation.id, assistantCreatedAt);
        handlers.done({ message: toMessageView(saved), conversation: toConversationView(updated) });
      } catch (error) {
        const name = error instanceof Error ? error.name : 'UnknownError';
        console.error(`[api] 更新会话失败 ${name}`);
        handlers.error({ code: ErrorCodes.INTERNAL_ERROR, message: '保存回复失败' });
      }
    } finally {
      this.activeGenerations.delete(conversation.id);
    }
  }

  private async findOwned(workspaceId: string, id: string): Promise<Conversation> {
    const conversation = await this.prisma.conversation.findFirst({ where: { id, workspaceId } });
    if (!conversation) throw notFound();
    return conversation;
  }

  private touchConversation(id: string, at: Date): Promise<Conversation> {
    return this.prisma.conversation.update({ where: { id }, data: { updatedAt: at } });
  }
}
