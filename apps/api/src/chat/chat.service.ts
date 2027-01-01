import { Inject, Injectable } from '@nestjs/common';
import { Agent, Conversation, Message, Prisma, ToolCallRecord } from '@prisma/client';

import { AppConfig } from '../config';
import { buildSystemPrompt } from '../agents/agent-context';
import { MemoryService } from '../memory/memory.service';
import { ErrorCodes, internalError, modelNotConfigured, notFound, validationError } from '../errors';
import { AiGateway } from '../gateway/ai-gateway';
import { JobsService } from '../jobs/jobs.service';
import { logError } from '../observability/logger';
import { PrismaService } from '../prisma.service';
import { SkillsService } from '../skills/skills.service';
import { APP_CONFIG } from '../tokens';
import { ToolDefinition } from '../tools/tool-registry';
import { ToolConfirmationsService } from '../tools/tool-confirmations.service';
import { buildToolsSection } from '../tools/tools-retrieval';
import { ToolsService } from '../tools/tools.service';
import { trimHistoryToBudget } from './context-budget';
import {
  CONTEXT_SUMMARY_TIMEOUT_MS,
  buildSummaryMessages,
  needsContextSummary,
  truncateSummary,
} from './context-summary';
import {
  DEFAULT_CONVERSATION_TITLE,
  deriveConversationTitle,
  parseRememberCommand,
  validateAgentId,
  validateConversationTitle,
  validateMessageContent,
} from './chat-input';
import { ChatAbortedError, UpstreamError } from './upstream';
import { acquireGenerationLock } from './generation-lock';
import {
  AllConversationsExport,
  ExportConversationInput,
  ExportMessageInput,
  ExportToolCallInput,
  buildAllConversationsExport,
  buildConversationExport,
} from './conversation-export';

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

export type ToolCallKindValue = 'read' | 'write';
export type ToolCallStatusValue = 'done' | 'failed' | 'denied' | 'timeout';

/** 助手消息附带的工具调用回放视图（D-062）：按发生顺序返回，不含工具完整返回内容。 */
export interface ToolCallView {
  id: string;
  name: string;
  kind: ToolCallKindValue;
  status: ToolCallStatusValue;
  arguments: string;
  summary: string;
  createdAt: string;
}

export interface MessageView {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
  /** 工具调用历史回放（D-062）：仅非空时附带。 */
  toolCalls?: ToolCallView[];
}

/** 上下文提示（D-064）：历史被字符预算裁剪时附带，供界面提示较早消息未带入或已压缩为摘要。 */
export interface ContextNoticeView {
  trimmedMessages: number;
  summarized: boolean;
}

/** 流式过程中收集的工具调用记录（D-062）：按事件更新状态，助手消息保存后统一落库。 */
interface CollectedToolCall {
  toolCallId: string;
  toolName: string;
  kind: ToolCallKindValue;
  arguments: string;
  status: ToolCallStatusValue;
  summary: string;
  resolved: boolean;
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
  done(payload: { message: MessageView; conversation: ConversationView; context?: ContextNoticeView }): void;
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

function toToolCallView(row: ToolCallRecord): ToolCallView {
  return {
    id: row.toolCallId,
    name: row.toolName,
    kind: row.kind === 'write' ? 'write' : 'read',
    status:
      row.status === 'failed' || row.status === 'denied' || row.status === 'timeout' ? row.status : 'done',
    arguments: row.arguments,
    summary: row.summary,
    createdAt: row.createdAt.toISOString(),
  };
}

function toolResultStatus(ok: boolean, reason?: 'denied' | 'timeout'): ToolCallStatusValue {
  if (reason === 'denied') return 'denied';
  if (reason === 'timeout') return 'timeout';
  return ok ? 'done' : 'failed';
}

function toExportConversation(row: ConversationWithAgent): ExportConversationInput {
  return {
    id: row.id,
    title: row.title,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    agent: { name: row.agent.name, slug: row.agent.slug, emoji: row.agent.emoji },
  };
}

/** 组装导出用消息列表（D-062）：助手消息附带按发生顺序排列的工具调用回放，用户消息无工具调用。 */
function toExportMessages(messages: Message[], records: ToolCallRecord[]): ExportMessageInput[] {
  const byMessage = new Map<string, ExportToolCallInput[]>();
  for (const record of records) {
    const view = toToolCallView(record);
    const list = byMessage.get(record.messageId) ?? [];
    list.push({
      id: view.id,
      name: view.name,
      kind: view.kind,
      status: view.status,
      arguments: view.arguments,
      summary: view.summary,
    });
    byMessage.set(record.messageId, list);
  }
  return messages.map((row) => ({
    id: row.id,
    role: row.role,
    content: row.content,
    createdAt: row.createdAt,
    toolCalls: row.role === 'assistant' ? (byMessage.get(row.id) ?? []) : [],
  }));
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
    // 隔离会话（D-063，定时任务执行创建）不进用户会话列表
    const rows = await this.prisma.conversation.findMany({
      where: { workspaceId, isolated: false, ...(agentFilter ? { agentId: agentFilter } : {}) },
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
  ): Promise<{ conversation: ConversationView; messages: MessageView[]; context?: ContextNoticeView }> {
    const conversation = await this.findOwned(workspaceId, id);
    const [messages, records] = await Promise.all([
      this.prisma.message.findMany({
        where: { conversationId: conversation.id, workspaceId },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      }),
      this.prisma.toolCallRecord.findMany({
        where: { conversationId: conversation.id, workspaceId },
        orderBy: [{ createdAt: 'asc' }, { toolCallId: 'asc' }],
      }),
    ]);
    const toolCallsByMessage = new Map<string, ToolCallView[]>();
    for (const record of records) {
      const list = toolCallsByMessage.get(record.messageId) ?? [];
      list.push(toToolCallView(record));
      toolCallsByMessage.set(record.messageId, list);
    }
    // 上下文提示（D-064）：按当前预算计算下一次发送会裁剪的最早消息条数；未裁剪时不附带字段以保持既有响应兼容
    const trimmed = trimHistoryToBudget(
      messages.map((row) => ({ role: row.role, content: row.content })),
      this.config.contextHistoryBudgetChars,
    );
    const summarized =
      this.config.contextSummaryThresholdChars > 0 &&
      trimmed.omitted > 0 &&
      conversation.contextSummaryMessageCount > 0 &&
      conversation.contextSummaryMessageCount <= trimmed.omitted &&
      conversation.contextSummary.trim().length > 0;
    const context: ContextNoticeView | undefined =
      trimmed.omitted > 0 ? { trimmedMessages: trimmed.omitted, summarized } : undefined;
    return {
      conversation: toConversationView(conversation),
      messages: messages.map((row) => {
        const view = toMessageView(row);
        const toolCalls = row.role === 'assistant' ? toolCallsByMessage.get(row.id) : undefined;
        return toolCalls && toolCalls.length > 0 ? { ...view, toolCalls } : view;
      }),
      ...(context ? { context } : {}),
    };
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

  /** 单会话导出（D-062）：返回会话视图、导出时间、建议文件名与 Markdown（含历史工具调用回放）。 */
  async exportConversation(
    workspaceId: string,
    id: string,
  ): Promise<{ conversation: ConversationView; exportedAt: string; filename: string; markdown: string }> {
    const conversation = await this.findOwned(workspaceId, id);
    const [messages, records] = await Promise.all([
      this.prisma.message.findMany({
        where: { conversationId: conversation.id, workspaceId },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      }),
      this.prisma.toolCallRecord.findMany({
        where: { conversationId: conversation.id, workspaceId },
        orderBy: [{ createdAt: 'asc' }, { toolCallId: 'asc' }],
      }),
    ]);
    const exportedAt = new Date();
    const { filename, markdown } = buildConversationExport({
      conversation: toExportConversation(conversation),
      messages: toExportMessages(messages, records),
      exportedAt,
    });
    return {
      conversation: toConversationView(conversation),
      exportedAt: exportedAt.toISOString(),
      filename,
      markdown,
    };
  }

  /** 全部会话导出（D-062）：当前空间全部会话各生成一个 Markdown 文件，不读写磁盘；隔离会话（D-063）不导出。 */
  async exportAllConversations(workspaceId: string): Promise<AllConversationsExport> {
    const conversations = await this.prisma.conversation.findMany({
      where: { workspaceId, isolated: false },
      include: { agent: true },
      orderBy: [{ updatedAt: 'desc' }, { createdAt: 'desc' }],
    });
    const ids = conversations.map((item) => item.id);
    const [messages, records] = await Promise.all([
      this.prisma.message.findMany({
        where: { workspaceId, conversationId: { in: ids } },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      }),
      this.prisma.toolCallRecord.findMany({
        where: { workspaceId, conversationId: { in: ids } },
        orderBy: [{ createdAt: 'asc' }, { toolCallId: 'asc' }],
      }),
    ]);
    const messagesByConversation = new Map<string, Message[]>();
    for (const message of messages) {
      const list = messagesByConversation.get(message.conversationId) ?? [];
      list.push(message);
      messagesByConversation.set(message.conversationId, list);
    }
    const recordsByConversation = new Map<string, ToolCallRecord[]>();
    for (const record of records) {
      const list = recordsByConversation.get(record.conversationId) ?? [];
      list.push(record);
      recordsByConversation.set(record.conversationId, list);
    }
    return buildAllConversationsExport({
      conversations: conversations.map((conversation) => ({
        conversation: toExportConversation(conversation),
        messages: toExportMessages(
          messagesByConversation.get(conversation.id) ?? [],
          recordsByConversation.get(conversation.id) ?? [],
        ),
      })),
      generatedAt: new Date(),
    });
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

    // 对话内显式「记住」指令（D-069）：确定性保存记忆与日记，不调用模型，未配置模型时也可用
    const remembered = parseRememberCommand(content);
    const runtime = this.config.modelSettings;
    if (!runtime && !remembered) throw modelNotConfigured();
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

      if (remembered) {
        await this.completeRememberCommand(workspaceId, conversation, remembered, userCreatedAt, signal, handlers);
        return;
      }

      const history = await this.prisma.message.findMany({
        where: { conversationId: conversation.id, workspaceId },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: { role: true, content: true },
      });
      // 上下文由服务端装配（REQ-20261230-agent-persona / REQ-20261230-memory-context / REQ-20261231-skills / REQ-20261231-tools / REQ-20270101-context-summary）：
      // 系统消息置于历史消息之前；记忆按「当前助手私有 + 共享」检索并带来源标注注入；
      // 技能按「全局 + 当前助手启用」注入目录并按用户消息关键词加载正文（工具开启且允许 read_skill 时只注入目录与提示，D-058）；
      // 工具调用开启且当前助手有可用工具时追加 `# 工具` 分区并向上游发送 tools；历史消息按字符预算从旧到新裁剪，当前用户消息始终保留（D-052）；
      // 自动摘要开启且历史超阈值时把被裁剪的较早消息生成摘要作为 `# 对话摘要` 参考数据注入，失败静默降级（D-064）
      let availableTools: ToolDefinition[] = [];
      if (this.config.toolsEnabled) {
        availableTools = await this.tools.resolveAvailableTools(workspaceId, conversation.agentId);
      }
      const useTools = availableTools.length > 0;
      const skillsDirectoryOnly = useTools && availableTools.some((tool) => tool.name === 'read_skill');
      const totalChars = history.reduce((sum, message) => sum + message.content.length, 0);
      const { messages: budgetedHistory, omitted } = trimHistoryToBudget(
        history,
        this.config.contextHistoryBudgetChars,
      );
      const storedSummary = conversation.contextSummary.trim();
      const storedCovered = conversation.contextSummaryMessageCount;
      const canReuseStored = storedSummary.length > 0 && storedCovered > 0 && storedCovered <= omitted;
      const summaryEnabled = this.config.contextSummaryThresholdChars > 0;
      const refreshSummary =
        summaryEnabled &&
        needsContextSummary({
          totalChars,
          omitted,
          thresholdChars: this.config.contextSummaryThresholdChars,
          coveredCount: storedCovered,
          hasSummary: canReuseStored,
        });
      const [profile, memorySection, skillsSection, generatedSummary] = await Promise.all([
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
        refreshSummary ? this.summarizeEarlierMessages(history.slice(0, omitted), signal) : Promise.resolve(''),
      ]);
      let summaryText = '';
      if (summaryEnabled && omitted > 0) {
        if (refreshSummary && generatedSummary) {
          summaryText = generatedSummary;
          try {
            await this.prisma.conversation.updateMany({
              where: { id: conversation.id, workspaceId },
              data: { contextSummary: summaryText, contextSummaryMessageCount: omitted },
            });
          } catch (error) {
            const name = error instanceof Error ? error.name : 'UnknownError';
            logError('chat.summary_save_failed', { message: `保存对话摘要失败 ${name}`, errorName: name });
          }
        } else if (canReuseStored) {
          // 未到刷新时机或本轮生成失败：沿用已有摘要，避免本轮上下文退化
          summaryText = storedSummary;
        }
      }
      const toolsSection = useTools ? buildToolsSection(availableTools) : '';
      const systemPrompt = buildSystemPrompt({
        agent: conversation.agent,
        profile: profile?.content ?? '',
        memory: memorySection,
        skills: skillsSection,
        tools: toolsSection,
        summary: summaryText,
        omittedMessages: omitted,
      });
      const contextNotice: ContextNoticeView | undefined =
        omitted > 0 ? { trimmedMessages: omitted, summarized: summaryText.length > 0 } : undefined;

      handlers.start();

      let assistantText = '';
      let upstreamFailure: { code: string; message: string } | null = null;
      let aborted = signal.aborted;
      const collectedToolCalls: CollectedToolCall[] = [];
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
              const kind: ToolCallKindValue = this.tools.isWriteTool(event.name) ? 'write' : 'read';
              const existing = collectedToolCalls.find((item) => !item.resolved && item.toolCallId === event.id);
              if (existing) {
                existing.toolName = event.name;
                existing.kind = kind;
                existing.arguments = event.arguments;
              } else {
                collectedToolCalls.push({
                  toolCallId: event.id,
                  toolName: event.name,
                  kind,
                  arguments: event.arguments,
                  status: 'failed',
                  summary: '未完成',
                  resolved: false,
                });
              }
              handlers.toolCall?.({ id: event.id, name: event.name, arguments: event.arguments });
            } else if (event.type === 'tool_confirmation') {
              const existing = collectedToolCalls.find((item) => !item.resolved && item.toolCallId === event.id);
              if (existing) {
                existing.toolName = event.name;
                existing.kind = 'write';
                existing.arguments = event.arguments;
              } else {
                collectedToolCalls.push({
                  toolCallId: event.id,
                  toolName: event.name,
                  kind: 'write',
                  arguments: event.arguments,
                  status: 'denied',
                  summary: '未确认',
                  resolved: false,
                });
              }
              handlers.toolConfirmation?.({
                id: event.id,
                confirmationId: event.confirmationId,
                name: event.name,
                arguments: event.arguments,
              });
            } else {
              const status = toolResultStatus(event.ok, event.reason);
              const existing = [...collectedToolCalls]
                .reverse()
                .find((item) => !item.resolved && item.toolCallId === event.id);
              if (existing) {
                existing.status = status;
                existing.summary = event.summary;
                existing.resolved = true;
              } else {
                collectedToolCalls.push({
                  toolCallId: event.id,
                  toolName: event.name,
                  kind: this.tools.isWriteTool(event.name) ? 'write' : 'read',
                  arguments: '',
                  status,
                  summary: event.summary,
                  resolved: true,
                });
              }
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
          logError('chat.stream_failed', { message: `模型流式生成异常 ${name}`, errorName: name });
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
          logError('chat.assistant_message_save_failed', { message: `保存助手消息失败 ${name}`, errorName: name });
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

      // 工具调用记录（D-062）：助手消息保存后写入（含中止保留部分时）；写入失败仅记日志，不影响回复与 done
      const toolCallViews: ToolCallView[] = [];
      if (saved && collectedToolCalls.length > 0) {
        const records = collectedToolCalls.map((item, index) => ({
          workspaceId,
          conversationId: conversation.id,
          messageId: saved.id,
          toolCallId: item.toolCallId,
          toolName: item.toolName,
          kind: item.kind,
          arguments: item.arguments,
          status: item.status,
          summary: item.summary,
          createdAt: new Date(assistantCreatedAt.getTime() + index),
        }));
        try {
          await this.prisma.toolCallRecord.createMany({ data: records });
          for (const record of records) {
            toolCallViews.push({
              id: record.toolCallId,
              name: record.toolName,
              kind: record.kind as ToolCallKindValue,
              status: record.status as ToolCallStatusValue,
              arguments: record.arguments,
              summary: record.summary,
              createdAt: record.createdAt.toISOString(),
            });
          }
        } catch (error) {
          const name = error instanceof Error ? error.name : 'UnknownError';
          logError('chat.tool_call_save_failed', { message: `保存工具调用记录失败 ${name}`, errorName: name });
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
        const doneMessage: MessageView =
          toolCallViews.length > 0 ? { ...toMessageView(saved), toolCalls: toolCallViews } : toMessageView(saved);
        handlers.done({
          message: doneMessage,
          conversation: toConversationView(updated),
          ...(contextNotice ? { context: contextNotice } : {}),
        });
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
          logError('chat.memory_extract_trigger_failed', { message: `记忆提炼触发异常 ${name}`, errorName: name });
        }
      } catch (error) {
        const name = error instanceof Error ? error.name : 'UnknownError';
        logError('chat.conversation_update_failed', { message: `更新会话失败 ${name}`, errorName: name });
        handlers.error({ code: ErrorCodes.INTERNAL_ERROR, message: '保存回复失败' });
      }
    } finally {
      await lock.release();
    }
  }

  /**
   * 完成对话内「记住」指令（D-069）：写入当前助手私有记忆条目与当日日记，保存固定回复并走既有 SSE 契约；
   * 不调用上游模型、不创建工具确认、不触发自动提炼。
   */
  private async completeRememberCommand(
    workspaceId: string,
    conversation: ConversationWithAgent,
    remembered: string,
    userCreatedAt: Date,
    signal: AbortSignal,
    handlers: StreamHandlers,
  ): Promise<void> {
    handlers.start();
    try {
      await this.memory.rememberExplicit(workspaceId, conversation.agentId, remembered, conversation.id);
    } catch (error) {
      const name = error instanceof Error ? error.name : 'UnknownError';
      logError('chat.remember_save_failed', { message: `保存记住指令失败 ${name}`, errorName: name });
      if (!signal.aborted) handlers.error({ code: ErrorCodes.INTERNAL_ERROR, message: '保存记忆失败' });
      return;
    }
    const reply = `好的，记住了：${remembered}`;
    const assistantCreatedAt = new Date(Math.max(Date.now(), userCreatedAt.getTime() + 1));
    let saved: Message;
    try {
      saved = await this.prisma.message.create({
        data: {
          conversationId: conversation.id,
          workspaceId,
          role: 'assistant',
          content: reply,
          createdAt: assistantCreatedAt,
        },
      });
    } catch (error) {
      const name = error instanceof Error ? error.name : 'UnknownError';
      logError('chat.remember_reply_save_failed', { message: `保存记住回复失败 ${name}`, errorName: name });
      if (!signal.aborted) {
        handlers.error(
          isForeignKeyError(error)
            ? { code: ErrorCodes.NOT_FOUND, message: '会话不存在或已被删除' }
            : { code: ErrorCodes.INTERNAL_ERROR, message: '保存回复失败' },
        );
      }
      return;
    }
    if (signal.aborted) {
      await this.touchConversation(conversation.id, assistantCreatedAt).catch(() => null);
      return;
    }
    handlers.delta(reply);
    try {
      const updated = await this.touchConversation(conversation.id, assistantCreatedAt);
      if (!updated) {
        handlers.error({ code: ErrorCodes.NOT_FOUND, message: '会话不存在或已被删除' });
        return;
      }
      handlers.done({ message: toMessageView(saved), conversation: toConversationView(updated) });
    } catch (error) {
      const name = error instanceof Error ? error.name : 'UnknownError';
      logError('chat.conversation_update_failed', { message: `更新会话失败 ${name}`, errorName: name });
      handlers.error({ code: ErrorCodes.INTERNAL_ERROR, message: '保存回复失败' });
    }
  }

  /** 生成较早消息摘要（D-064）：只记异常名；失败、超时或中止返回空串，由调用方降级为无摘要。 */
  private async summarizeEarlierMessages(
    messages: { role: string; content: string }[],
    signal: AbortSignal,
  ): Promise<string> {
    try {
      const request = buildSummaryMessages(messages, this.config.contextSummaryMaxInputChars);
      if (request.length === 0) return '';
      const raw = await this.gateway.complete({
        messages: request,
        signal,
        timeoutMs: CONTEXT_SUMMARY_TIMEOUT_MS,
      });
      return truncateSummary(raw, this.config.contextSummaryMaxChars);
    } catch (error) {
      const name = error instanceof Error ? error.name : 'UnknownError';
      logError('chat.summary_generate_failed', { message: `生成对话摘要失败 ${name}`, errorName: name });
      return '';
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
