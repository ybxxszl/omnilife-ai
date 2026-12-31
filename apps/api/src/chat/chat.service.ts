import { Inject, Injectable } from '@nestjs/common';
import { Agent, Conversation, Message, Prisma } from '@prisma/client';

import { AppConfig } from '../config';
import { buildSystemPrompt } from '../agents/agent-context';
import { MemoryService } from '../memory/memory.service';
import { ErrorCodes, internalError, modelNotConfigured, notFound, validationError } from '../errors';
import { AiGateway } from '../gateway/ai-gateway';
import { JobsService } from '../jobs/jobs.service';
import { PrismaService } from '../prisma.service';
import { SkillsService } from '../skills/skills.service';
import { APP_CONFIG } from '../tokens';
import { ToolDefinition } from '../tools/tool-registry';
import { ToolConfirmationsService } from '../tools/tool-confirmations.service';
import { buildToolsSection } from '../tools/tools-retrieval';
import { ToolsService } from '../tools/tools.service';
import { trimHistoryToBudget } from './context-budget';
import {
  DEFAULT_CONVERSATION_TITLE,
  deriveConversationTitle,
  validateAgentId,
  validateConversationTitle,
  validateMessageContent,
} from './chat-input';
import { ChatAbortedError, UpstreamError } from './upstream';
import { acquireGenerationLock } from './generation-lock';

export interface ConversationAgentView {
  id: string;
  slug: string;
  name: string;
  emoji: string;
}

export interface ConversationView {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  agentId: string;
  agent: ConversationAgentView;
}

type ConversationWithAgent = Conversation & { agent: Agent };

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
  /** 工具调用开始（D-058）：仅 SSE 展示，不落库。 */
  toolCall?(payload: { id: string; name: string; arguments: string }): void;
  /** 写入工具等待用户确认（D-059）：仅 SSE 展示，不落库。 */
  toolConfirmation?(payload: { id: string; confirmationId: string; name: string; arguments: string }): void;
  /** 工具执行结束（D-058 / D-059）：ok=false 表示工具不可用、参数非法、执行失败、用户拒绝或确认超时。 */
  toolResult?(payload: {
    id: string;
    name: string;
    ok: boolean;
    summary: string;
    reason?: 'denied' | 'timeout';
  }): void;
  done(payload: { message: MessageView; conversation: ConversationView }): void;
  error(payload: { code: string; message: string }): void;
}

function toConversationView(row: ConversationWithAgent): ConversationView {
  return {
    id: row.id,
    title: row.title,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    agentId: row.agentId,
    agent: {
      id: row.agent.id,
      slug: row.agent.slug,
      name: row.agent.name,
      emoji: row.agent.emoji,
    },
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

function isForeignKeyError(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2003';
}

@Injectable()
export class ChatService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly memory: MemoryService,
    private readonly skills: SkillsService,
    private readonly tools: ToolsService,
    private readonly confirmations: ToolConfirmationsService,
    private readonly gateway: AiGateway,
    private readonly jobs: JobsService,
  ) {}

  /** 提交写入工具确认决定（D-059）：按空间与会话归属隔离，幂等返回当前状态。 */
  decideToolConfirmation(
    workspaceId: string,
    conversationId: string,
    confirmationId: string,
    body: unknown,
  ): Promise<{ confirmation: { id: string; status: string } }> {
    return this.confirmations.decide(workspaceId, conversationId, confirmationId, body);
  }

  /** 模型服务是否已通过环境变量配置（D-031）；只返回布尔值，不暴露配置内容。 */
  getStatus(): { modelConfigured: boolean } {
    return { modelConfigured: this.config.modelSettings !== null };
  }

  async listConversations(
    workspaceId: string,
    agentId?: unknown,
  ): Promise<{ conversations: ConversationView[] }> {
    let agentFilter: string | undefined;
    if (agentId !== undefined) {
      const valid = validateAgentId(agentId);
      if (!valid) throw validationError();
      agentFilter = valid;
    }
    const rows = await this.prisma.conversation.findMany({
      where: { workspaceId, ...(agentFilter ? { agentId: agentFilter } : {}) },
      include: { agent: true },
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

    let agent: Agent | null;
    if (payload.agentId !== undefined) {
      const agentId = validateAgentId(payload.agentId);
      if (!agentId) throw validationError();
      // 只允许当前空间的启用助手；不存在、停用或他空间统一按参数不合法处理，不泄露存在性
      agent = await this.prisma.agent.findFirst({ where: { id: agentId, workspaceId, enabled: true } });
      if (!agent) throw validationError();
    } else {
      agent = await this.prisma.agent.findFirst({
        where: { workspaceId, enabled: true, isDefault: true },
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      });
      if (!agent) {
        agent = await this.prisma.agent.findFirst({
          where: { workspaceId, enabled: true },
          orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
        });
      }
      if (!agent) throw internalError();
    }

    const row = await this.prisma.conversation.create({
      data: { workspaceId, agentId: agent.id, title },
      include: { agent: true },
    });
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
    // 生成锁为数据库级（D-039）：原子获取 Conversation.generatingAt，多实例共享数据库时同样互斥
    const lock = await acquireGenerationLock(this.prisma, { workspaceId, conversationId: conversation.id });

    try {
      const userCreatedAt = new Date();
      try {
        await this.prisma.$transaction(async (tx) => {
          await tx.message.create({
            data: { conversationId: conversation.id, workspaceId, role: 'user', content, createdAt: userCreatedAt },
          });
          // 事务内判定首条用户消息（计数含刚写入的一条），避免事务外读标题与并发重命名产生竞态；
          // 自动标题用条件更新：仅当标题仍为默认值时才改名，不覆盖用户并发改过的标题（D-026）
          const userCount = await tx.message.count({
            where: { conversationId: conversation.id, workspaceId, role: 'user' },
          });
          const updated = userCount === 1
            ? await tx.conversation.updateMany({
                where: { id: conversation.id, title: DEFAULT_CONVERSATION_TITLE },
                data: { title: deriveConversationTitle(content), updatedAt: userCreatedAt },
              })
            : { count: 0 };
          if (updated.count === 0) {
            await tx.conversation.updateMany({
              where: { id: conversation.id },
              data: { updatedAt: userCreatedAt },
            });
          }
        });
      } catch (error) {
        // 会话在取得生成锁之后、用户消息落库之前被并发删除：外键冲突按 NOT_FOUND 返回，不误报为内部错误
        if (isForeignKeyError(error)) throw notFound();
        throw error;
      }

      const history = await this.prisma.message.findMany({
        where: { conversationId: conversation.id, workspaceId },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: { role: true, content: true },
      });
      // 上下文由服务端装配（REQ-20261230-agent-persona / REQ-20261230-memory-context / REQ-20261231-skills / REQ-20261231-tools）：
      // 系统消息置于历史消息之前；记忆按「当前助手私有 + 共享」检索并带来源标注注入；
      // 技能按「全局 + 当前助手启用」注入目录并按用户消息关键词加载正文（工具开启且允许 read_skill 时只注入目录与提示，D-058）；
      // 工具调用开启且当前助手有可用工具时追加 `# 工具` 分区并向上游发送 tools；历史消息按字符预算从旧到新裁剪，当前用户消息始终保留（D-052）
      let availableTools: ToolDefinition[] = [];
      if (this.config.toolsEnabled) {
        availableTools = await this.tools.resolveAvailableTools(workspaceId, conversation.agentId);
      }
      const useTools = availableTools.length > 0;
      const skillsDirectoryOnly = useTools && availableTools.some((tool) => tool.name === 'read_skill');
      const [profile, memorySection, skillsSection] = await Promise.all([
        this.prisma.userProfile.findUnique({ where: { workspaceId } }),
        this.memory.buildMemoryContext({
          workspaceId,
          agentId: conversation.agentId,
          query: content,
          budgetChars: this.config.contextMemoryBudgetChars,
        }),
        this.skills.buildSkillsContext({
          workspaceId,
          agentId: conversation.agentId,
          query: content,
          budgetChars: this.config.contextSkillsBudgetChars,
          directoryOnly: skillsDirectoryOnly,
        }),
      ]);
      const { messages: budgetedHistory, omitted } = trimHistoryToBudget(
        history,
        this.config.contextHistoryBudgetChars,
      );
      const toolsSection = useTools ? buildToolsSection(availableTools) : '';
      const systemPrompt = buildSystemPrompt({
        agent: conversation.agent,
        profile: profile?.content ?? '',
        memory: memorySection,
        skills: skillsSection,
        tools: toolsSection,
        omittedMessages: omitted,
      });

      handlers.start();

      let assistantText = '';
      let upstreamFailure: { code: string; message: string } | null = null;
      let aborted = signal.aborted;
      try {
        const messages = [
          { role: 'system' as const, content: systemPrompt },
          ...budgetedHistory.map((message) => ({ role: message.role, content: message.content })),
        ];
        if (useTools) {
          const executeTool = this.tools.createExecutor({
            workspaceId,
            agentId: conversation.agentId,
            allowedTools: availableTools.map((tool) => tool.name),
            mcpTools: availableTools
              .filter((tool) => tool.mcp !== undefined)
              .map((tool) => ({
                name: tool.name,
                serverName: tool.mcp!.serverName,
                remoteName: tool.mcp!.remoteName,
              })),
            signal,
          });
          const writeTools = new Set(
            availableTools.filter((tool) => tool.kind === 'write').map((tool) => tool.name),
          );
          for await (const event of this.gateway.streamChatWithTools({
            messages,
            tools: availableTools.map((tool) => ({
              type: 'function' as const,
              function: { name: tool.name, description: tool.description, parameters: tool.parameters },
            })),
            executeTool,
            // 仅当前助手可用清单里的写入工具需确认（D-059）；未授权写入工具走执行器返回不可用，不触发确认
            shouldConfirm: (call) => writeTools.has(call.name),
            createConfirmation: async (call) => {
              const created = await this.confirmations.create(workspaceId, conversation.id, call);
              return { confirmationId: created.id };
            },
            waitForConfirmation: (confirmationId) =>
              this.confirmations.waitForDecision(workspaceId, conversation.id, confirmationId, signal),
            signal,
          })) {
            if (event.type === 'text') {
              assistantText += event.text;
              handlers.delta(event.text);
            } else if (event.type === 'tool_call') {
              handlers.toolCall?.({ id: event.id, name: event.name, arguments: event.arguments });
            } else if (event.type === 'tool_confirmation') {
              handlers.toolConfirmation?.({
                id: event.id,
                confirmationId: event.confirmationId,
                name: event.name,
                arguments: event.arguments,
              });
            } else {
              handlers.toolResult?.({
                id: event.id,
                name: event.name,
                ok: event.ok,
                summary: event.summary,
                ...(event.reason ? { reason: event.reason } : {}),
              });
            }
          }
        } else {
          for await (const delta of this.gateway.streamChat({ messages, signal })) {
            assistantText += delta;
            handlers.delta(delta);
          }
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
          if (!aborted) {
            // 会话在生成期间被并发删除：外键冲突按 NOT_FOUND 返回，不误报为内部错误
            handlers.error(
              isForeignKeyError(error)
                ? { code: ErrorCodes.NOT_FOUND, message: '会话不存在或已被删除' }
                : { code: ErrorCodes.INTERNAL_ERROR, message: '保存回复失败' },
            );
          }
          return;
        }
      }

      if (aborted) {
        // 客户端已断开：保留已生成部分（若有），不再写事件
        if (saved) await this.touchConversation(conversation.id, assistantCreatedAt).catch(() => null);
        return;
      }

      if (upstreamFailure) {
        if (saved) await this.touchConversation(conversation.id, assistantCreatedAt).catch(() => null);
        handlers.error(upstreamFailure);
        return;
      }

      if (!saved) {
        handlers.error({ code: ErrorCodes.UPSTREAM_ERROR, message: '模型服务未返回内容' });
        return;
      }

      try {
        const updated = await this.touchConversation(conversation.id, assistantCreatedAt);
        if (!updated) {
          // 会话在保存回复后被并发删除：明确返回 NOT_FOUND，而不是内部错误
          handlers.error({ code: ErrorCodes.NOT_FOUND, message: '会话不存在或已被删除' });
          return;
        }
        handlers.done({ message: toMessageView(saved), conversation: toConversationView(updated) });
        // 完整回复落库后异步触发记忆提炼（D-054）：不阻塞 SSE、失败不影响本轮回复与落库
        try {
          this.jobs.scheduleExtraction({
            workspaceId,
            agentId: conversation.agentId,
            conversationId: conversation.id,
            assistantMessageId: saved.id,
            userContent: content,
            assistantContent: saved.content,
          });
        } catch (error) {
          const name = error instanceof Error ? error.name : 'UnknownError';
          console.error(`[api] 记忆提炼触发异常 ${name}`);
        }
      } catch (error) {
        const name = error instanceof Error ? error.name : 'UnknownError';
        console.error(`[api] 更新会话失败 ${name}`);
        handlers.error({ code: ErrorCodes.INTERNAL_ERROR, message: '保存回复失败' });
      }
    } finally {
      await lock.release();
    }
  }

  private async findOwned(workspaceId: string, id: string): Promise<ConversationWithAgent> {
    const conversation = await this.prisma.conversation.findFirst({
      where: { id, workspaceId },
      include: { agent: true },
    });
    if (!conversation) throw notFound();
    return conversation;
  }

  /** 更新会话活跃时间；会话已被并发删除时返回 null（不再抛 P2025 被归类为内部错误）。 */
  private async touchConversation(id: string, at: Date): Promise<ConversationWithAgent | null> {
    const result = await this.prisma.conversation.updateMany({ where: { id }, data: { updatedAt: at } });
    if (result.count === 0) return null;
    return this.prisma.conversation.findUnique({ where: { id }, include: { agent: true } });
  }
}
