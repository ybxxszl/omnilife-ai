import { Inject, Injectable } from '@nestjs/common';
import { logError } from '../observability/logger';
import { Prisma } from '@prisma/client';

import { AppConfig } from '../config';
import { ChatAbortedError } from '../chat/upstream';
import { notFound, validationError } from '../errors';
import {
  validateDailyNoteContent,
  validateKnowledgePageTags,
  validateKnowledgePageTitle,
  validateKnowledgePageToolBody,
  validateKnowledgePageType,
  validateMemoryEntryContent,
  validateMemoryEntryKind,
  validateMemoryQuery,
} from '../memory/memory-input';
import { MemoryService } from '../memory/memory.service';
import { McpClientError } from '../mcp/mcp-client';
import { McpService } from '../mcp/mcp.service';
import { PrismaService } from '../prisma.service';
import { validateSkillSlug } from '../skills/skills-input';
import { APP_CONFIG } from '../tokens';
import { BUILTIN_TOOLS, ToolDefinition, getBuiltinTool } from './tool-registry';
import {
  ToolPolicy,
  defaultToolPolicy,
  normalizeToolPolicy,
  resolveAvailableTools,
  validateToolPolicyPatch,
} from './tools-input';
import {
  SEARCH_MEMORY_DEFAULT_LIMIT,
  SEARCH_MEMORY_MAX_LIMIT,
  formatMemorySearchResult,
  parseToolArguments,
  rankMemorySearchEntries,
  rankMemorySearchPages,
  truncateToolResult,
} from './tools-retrieval';

export interface ToolInfoView {
  name: string;
  description: string;
  kind: 'read' | 'write';
  parameters: ToolDefinition['parameters'];
}

export interface ToolPolicyView {
  toolPolicy: ToolPolicy;
  tools: string[];
}

function toToolInfoView(tool: ToolDefinition): ToolInfoView {
  return {
    name: tool.name,
    description: tool.description,
    kind: tool.kind,
    parameters: tool.parameters,
  };
}

export interface ToolCallInput {
  id: string;
  name: string;
  arguments: string;
}

export interface ToolExecutionOutcome {
  ok: boolean;
  /** 给前端展示的短摘要（不落库）。 */
  summary: string;
  /** 回传给模型的完整工具结果文本（已截断）。 */
  content: string;
}

export interface McpToolBinding {
  name: string;
  serverName: string;
  remoteName: string;
}

export interface ToolExecutorContext {
  workspaceId: string;
  agentId: string;
  signal?: AbortSignal;
  /** 当前助手允许的工具名；缺省按默认策略（只读工具）计算。 */
  allowedTools?: string[];
  /** 当前助手允许的外部 MCP 工具绑定（D-060）；缺省时外部工具不可用。 */
  mcpTools?: McpToolBinding[];
}

const TOOL_ERROR_NAME_MAX = 64;
const SEARCH_ENTRY_LIMIT = 200;
const SEARCH_KNOWLEDGE_LIMIT = 100;
const SKILL_ATTACHMENT_DISPLAY_MAX = 50;

function sanitizeToolName(name: string): string {
  const cleaned = name.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (cleaned.length === 0) return '未知工具';
  return cleaned.length > TOOL_ERROR_NAME_MAX ? `${cleaned.slice(0, TOOL_ERROR_NAME_MAX)}…` : cleaned;
}

function formatShanghaiDateTime(at: Date): string {
  const shifted = new Date(at.getTime() + 8 * 60 * 60 * 1000);
  const pad = (value: number): string => String(value).padStart(2, '0');
  const date = `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())}`;
  const time = `${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())}:${pad(shifted.getUTCSeconds())}`;
  return `${date} ${time}`;
}

/**
 * 工具服务（REQ-20261231-tools，D-058；REQ-20261231-tool-write，D-059；REQ-20261231-mcp，D-060）：
 * 工具清单与按助手策略计算、策略查询与更新、内置工具执行（只读与写入）；
 * MCP_ENABLED=true 时并入已启用远程 MCP 服务的工具（经 McpService 发现与调用）。
 * 内置工具执行只读/只写当前空间数据库，不访问外部网络、不执行脚本、不读写文件。
 */
@Injectable()
export class ToolsService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly memory: MemoryService,
    private readonly mcp: McpService,
  ) {}

  listTools(): { enabled: boolean; mcpEnabled: boolean; tools: ToolInfoView[] } {
    return {
      enabled: this.config.toolsEnabled,
      mcpEnabled: this.config.mcpEnabled,
      tools: BUILTIN_TOOLS.map(toToolInfoView),
    };
  }

  /** 工具类型判定（D-062）：内置写入工具与 MCP 外部工具（mcp__ 前缀）记为 write，其余按只读。 */
  isWriteTool(name: string): boolean {
    if (name.startsWith('mcp__')) return true;
    return BUILTIN_TOOLS.some((tool) => tool.name === name && tool.kind === 'write');
  }

  /**
   * 当前空间可注册工具清单（REQ-20261231-manage-console，D-061）：
   * 内置工具 + MCP_ENABLED=true 时已启用 MCP 服务的外部工具（单服务发现失败跳过），供平台管理勾选授权。
   */
  async listRegisteredTools(
    workspaceId: string,
  ): Promise<{ enabled: boolean; mcpEnabled: boolean; tools: ToolInfoView[] }> {
    const registered = await this.resolveRegisteredTools(workspaceId);
    return {
      enabled: this.config.toolsEnabled,
      mcpEnabled: this.config.mcpEnabled,
      tools: registered.map(toToolInfoView),
    };
  }

  async getToolPolicy(workspaceId: string, agentId: string): Promise<ToolPolicyView> {
    const agent = await this.prisma.agent.findFirst({ where: { id: agentId, workspaceId } });
    if (!agent) throw notFound();
    const policy = normalizeToolPolicy(agent.toolPolicy);
    const registered = await this.resolveRegisteredTools(workspaceId);
    return {
      toolPolicy: policy,
      tools: resolveAvailableTools(registered, policy).map((tool) => tool.name),
    };
  }

  async updateToolPolicy(workspaceId: string, agentId: string, body: unknown): Promise<ToolPolicyView> {
    const patch = validateToolPolicyPatch(body);
    if (!patch) throw validationError();
    const agent = await this.prisma.agent.findFirst({ where: { id: agentId, workspaceId } });
    if (!agent) throw notFound();
    const current = normalizeToolPolicy(agent.toolPolicy);
    const next: ToolPolicy = {
      allow: patch.allow !== undefined ? patch.allow : current.allow,
      deny: patch.deny !== undefined ? patch.deny : current.deny,
    };
    const updated = await this.prisma.agent.update({
      where: { id: agent.id },
      data: { toolPolicy: next as unknown as Prisma.InputJsonValue },
    });
    const policy = normalizeToolPolicy(updated.toolPolicy);
    const registered = await this.resolveRegisteredTools(workspaceId);
    return {
      toolPolicy: policy,
      tools: resolveAvailableTools(registered, policy).map((tool) => tool.name),
    };
  }

  /** 当前助手在工具策略下可用的工具；助手缺失时按默认策略（只读允许、写入拒绝）；MCP_ENABLED=true 时并入外部工具。 */
  async resolveAvailableTools(workspaceId: string, agentId: string): Promise<ToolDefinition[]> {
    const agent = await this.prisma.agent.findFirst({
      where: { id: agentId, workspaceId },
      select: { toolPolicy: true },
    });
    const policy = agent ? normalizeToolPolicy(agent.toolPolicy) : defaultToolPolicy();
    const registered = await this.resolveRegisteredTools(workspaceId);
    return resolveAvailableTools(registered, policy);
  }

  /** 当前空间注册的工具：内置工具 +（MCP_ENABLED=true 时）已启用 MCP 服务发现的工具。 */
  private async resolveRegisteredTools(workspaceId: string): Promise<ToolDefinition[]> {
    if (!this.config.mcpEnabled) return BUILTIN_TOOLS;
    const mcpTools = await this.mcp.resolveMcpTools(workspaceId);
    return [...BUILTIN_TOOLS, ...mcpTools];
  }

  /**
   * 创建绑定当前对话上下文的工具执行器：未知/未授权工具、参数非法、执行异常均转为失败结果文本，
   * 由模型继续生成而不是抛错；客户端中止时抛 ChatAbortedError 停止后续轮次。
   */
  createExecutor(context: ToolExecutorContext): (call: ToolCallInput) => Promise<ToolExecutionOutcome> {
    const allowed = new Set(
      context.allowedTools ??
        resolveAvailableTools(BUILTIN_TOOLS, defaultToolPolicy()).map((tool) => tool.name),
    );
    return async (call: ToolCallInput): Promise<ToolExecutionOutcome> => {
      if (context.signal?.aborted) throw new ChatAbortedError();
      const builtin = getBuiltinTool(call.name);
      const binding = builtin ? undefined : context.mcpTools?.find((tool) => tool.name === call.name);
      if ((!builtin && !binding) || !allowed.has(call.name)) {
        return this.finalize({
          ok: false,
          summary: '工具不可用',
          content: `工具 ${sanitizeToolName(call.name)} 当前不可用，请使用已提供的工具或直接回答。`,
        });
      }
      const displayName = builtin ? builtin.name : binding!.name;
      const parsed = parseToolArguments(call.arguments);
      if (!parsed.ok) {
        return this.finalize({
          ok: false,
          summary: '参数不合法',
          content: `工具 ${displayName} 的参数不是合法的 JSON 对象，请修正后重试。`,
        });
      }
      try {
        const outcome = builtin
          ? await this.executeBuiltin(builtin.name, parsed.value, context)
          : await this.executeMcp(binding!, parsed.value, context);
        if (context.signal?.aborted) throw new ChatAbortedError();
        return this.finalize(outcome);
      } catch (error) {
        if (error instanceof ChatAbortedError) throw error;
        if (error instanceof McpClientError) {
          logError('tools.mcp_call_failed', {
            message: `MCP 工具调用失败 ${binding?.serverName ?? 'unknown'} ${error.name}`,
            server: binding?.serverName ?? 'unknown',
            errorName: error.name,
          });
          if (error.kind === 'unavailable') {
            return this.finalize({
              ok: false,
              summary: '工具不可用',
              content: `工具 ${sanitizeToolName(displayName)} 当前不可用，请使用已提供的工具或直接回答。`,
            });
          }
          return this.finalize({
            ok: false,
            summary: '外部工具调用失败',
            content: '外部工具调用失败，请稍后重试或直接回答。',
          });
        }
        const name = error instanceof Error ? error.name : 'UnknownError';
        logError('tools.execution_failed', {
          message: `工具执行异常 ${displayName} ${name}`,
          tool: displayName,
          errorName: name,
        });
        return this.finalize({
          ok: false,
          summary: '工具执行失败',
          content: '工具执行失败，请稍后重试或直接回答。',
        });
      }
    };
  }

  private finalize(outcome: ToolExecutionOutcome): ToolExecutionOutcome {
    return { ...outcome, content: truncateToolResult(outcome.content) };
  }

  /** 外部 MCP 工具（D-060）：结果文本回传模型，远程 isError 视为失败，异常由外层统一降级。 */
  private async executeMcp(
    binding: McpToolBinding,
    args: Record<string, unknown>,
    context: ToolExecutorContext,
  ): Promise<ToolExecutionOutcome> {
    const result = await this.mcp.callTool(
      context.workspaceId,
      binding.serverName,
      binding.remoteName,
      args,
      context.signal,
    );
    if (context.signal?.aborted) throw new ChatAbortedError();
    if (!result.ok) {
      return { ok: false, summary: '外部工具返回错误', content: result.text };
    }
    return { ok: true, summary: '已完成外部工具调用', content: result.text };
  }

  private async executeBuiltin(
    name: string,
    args: Record<string, unknown>,
    context: ToolExecutorContext,
  ): Promise<ToolExecutionOutcome> {
    if (name === 'read_skill') return this.executeReadSkill(args, context);
    if (name === 'search_memory') return this.executeSearchMemory(args, context);
    if (name === 'get_current_time') return this.executeGetCurrentTime();
    if (name === 'save_memory') return this.executeSaveMemory(args, context);
    if (name === 'append_daily_note') return this.executeAppendDailyNote(args, context);
    if (name === 'save_shared_memory') return this.executeSaveSharedMemory(args, context);
    if (name === 'save_knowledge_page') return this.executeSaveKnowledgePage(args, context);
    return { ok: false, summary: '工具不可用', content: `工具 ${sanitizeToolName(name)} 当前不可用。` };
  }

  private async executeReadSkill(
    args: Record<string, unknown>,
    context: ToolExecutorContext,
  ): Promise<ToolExecutionOutcome> {
    const slug = validateSkillSlug(args.slug);
    if (!slug) {
      return {
        ok: false,
        summary: '参数不合法',
        content: '缺少或非法的 slug 参数（需为小写字母、数字与连字符组成的技能 slug）。',
      };
    }
    const rows = await this.prisma.skill.findMany({
      where: {
        workspaceId: context.workspaceId,
        slug,
        enabled: true,
        OR: [{ agentId: null }, { agentId: context.agentId }],
      },
      orderBy: [{ id: 'asc' }],
    });
    // 同 slug 助手级覆盖全局
    const skill = rows.find((row) => row.agentId === context.agentId) ?? rows.find((row) => row.agentId === null);
    if (!skill) {
      return { ok: false, summary: '未找到技能', content: `未找到可用的技能：${slug}。` };
    }
    const attachments =
      skill.attachments.length === 0
        ? '（无）'
        : skill.attachments.slice(0, SKILL_ATTACHMENT_DISPLAY_MAX).join('、');
    const content = [
      `## 技能 · ${skill.name}`,
      `技能 slug：${skill.slug}`,
      `描述：${skill.description}`,
      `附件：${attachments}`,
      '',
      `[技能 · ${skill.name}] ${skill.content}`,
    ].join('\n');
    return { ok: true, summary: `已读取技能：${skill.name}`, content };
  }

  private async executeSearchMemory(
    args: Record<string, unknown>,
    context: ToolExecutorContext,
  ): Promise<ToolExecutionOutcome> {
    const query = validateMemoryQuery(args.query);
    if (!query) {
      return { ok: false, summary: '参数不合法', content: '缺少或非法的 query 参数（1–100 字符）。' };
    }
    let limit = SEARCH_MEMORY_DEFAULT_LIMIT;
    if (args.limit !== undefined) {
      if (
        typeof args.limit !== 'number' ||
        !Number.isInteger(args.limit) ||
        args.limit < 1 ||
        args.limit > SEARCH_MEMORY_MAX_LIMIT
      ) {
        return {
          ok: false,
          summary: '参数不合法',
          content: `limit 需为 1–${SEARCH_MEMORY_MAX_LIMIT} 的整数。`,
        };
      }
      limit = args.limit;
    }

    const [entryRows, pageRows] = await Promise.all([
      this.prisma.memoryEntry.findMany({
        where: {
          workspaceId: context.workspaceId,
          status: 'active',
          OR: [
            { agentId: context.agentId, privacyTier: 'private' },
            { agentId: null, privacyTier: 'shared' },
          ],
        },
        orderBy: [{ updatedAt: 'desc' }],
        take: SEARCH_ENTRY_LIMIT,
      }),
      this.prisma.knowledgePage.findMany({
        where: { workspaceId: context.workspaceId, status: 'active' },
        orderBy: [{ updatedAt: 'desc' }],
        take: SEARCH_KNOWLEDGE_LIMIT,
      }),
    ]);

    const entries = rankMemorySearchEntries(
      entryRows.map((row) => ({
        id: row.id,
        agentId: row.agentId,
        content: row.content,
        tags: row.tags,
        privacyTier: row.privacyTier,
        updatedAt: row.updatedAt,
      })),
      query,
      limit,
    );
    const pages = rankMemorySearchPages(
      pageRows.map((row) => ({
        id: row.id,
        title: row.title,
        pageType: row.pageType,
        tags: row.tags,
        body: row.body,
        updatedAt: row.updatedAt,
      })),
      query,
      limit,
    );
    const { content, count } = formatMemorySearchResult(entries, pages, query);
    return {
      ok: true,
      summary: count > 0 ? `找到 ${count} 条相关内容` : '未找到相关记忆',
      content,
    };
  }

  private executeGetCurrentTime(): ToolExecutionOutcome {
    const now = new Date();
    const text = formatShanghaiDateTime(now);
    return { ok: true, summary: `当前时间 ${text}`, content: `当前时间（Asia/Shanghai）：${text}` };
  }

  /** 写入类工具（D-059）：由网关在用户确认允许后才会调用执行器；未授权时由外层统一返回不可用。 */
  private async executeSaveMemory(
    args: Record<string, unknown>,
    context: ToolExecutorContext,
  ): Promise<ToolExecutionOutcome> {
    const content = validateMemoryEntryContent(args.content);
    if (!content) {
      return {
        ok: false,
        summary: '参数不合法',
        content: '缺少或非法的 content 参数（1–1000 字符）。',
      };
    }
    let kind: 'fact' | 'preference' | 'lesson' | 'decision' = 'fact';
    if (args.kind !== undefined) {
      const validKind = validateMemoryEntryKind(args.kind);
      if (!validKind) {
        return {
          ok: false,
          summary: '参数不合法',
          content: 'kind 参数需为 fact、preference、lesson 或 decision。',
        };
      }
      kind = validKind;
    }
    await this.prisma.memoryEntry.create({
      data: {
        workspaceId: context.workspaceId,
        agentId: context.agentId,
        kind,
        content,
        tags: [],
        privacyTier: 'private',
        source: 'tool',
        confidence: 1,
      },
    });
    return {
      ok: true,
      summary: '已保存记忆',
      content: `已保存到当前助手的私有记忆（类型：${kind}）：${content}`,
    };
  }

  private async executeAppendDailyNote(
    args: Record<string, unknown>,
    context: ToolExecutorContext,
  ): Promise<ToolExecutionOutcome> {
    const content = validateDailyNoteContent(args.content);
    if (!content) {
      return {
        ok: false,
        summary: '参数不合法',
        content: '缺少或非法的 content 参数（1–2000 字符）。',
      };
    }
    const { note } = await this.memory.appendDailyNote(context.workspaceId, {
      agentId: context.agentId,
      content,
    });
    return {
      ok: true,
      summary: '已追加今日日记',
      content: `已追加到当前助手 ${note.date} 的每日日记。`,
    };
  }

  /** 共享记忆写入（D-062）：agentId 为空、privacyTier=shared，全助手可见；须显式授权并确认。 */
  private async executeSaveSharedMemory(
    args: Record<string, unknown>,
    context: ToolExecutorContext,
  ): Promise<ToolExecutionOutcome> {
    const content = validateMemoryEntryContent(args.content);
    if (!content) {
      return {
        ok: false,
        summary: '参数不合法',
        content: '缺少或非法的 content 参数（1–1000 字符）。',
      };
    }
    let kind: 'fact' | 'preference' | 'lesson' | 'decision' = 'fact';
    if (args.kind !== undefined) {
      const validKind = validateMemoryEntryKind(args.kind);
      if (!validKind) {
        return {
          ok: false,
          summary: '参数不合法',
          content: 'kind 参数需为 fact、preference、lesson 或 decision。',
        };
      }
      kind = validKind;
    }
    await this.prisma.memoryEntry.create({
      data: {
        workspaceId: context.workspaceId,
        agentId: null,
        kind,
        content,
        tags: [],
        privacyTier: 'shared',
        source: 'tool',
        confidence: 1,
        status: 'active',
      },
    });
    return {
      ok: true,
      summary: '已保存共享记忆',
      content: `已保存到共享记忆（所有助手可见，类型：${kind}）：${content}`,
    };
  }

  /** 知识库页面写入（D-062）：status=active、无来源引用与 sourceKey；正文工具侧上限 20000 字符。 */
  private async executeSaveKnowledgePage(
    args: Record<string, unknown>,
    context: ToolExecutorContext,
  ): Promise<ToolExecutionOutcome> {
    const title = validateKnowledgePageTitle(args.title);
    if (!title) {
      return {
        ok: false,
        summary: '参数不合法',
        content: '缺少或非法的 title 参数（1–200 字符）。',
      };
    }
    const body = validateKnowledgePageToolBody(args.body);
    if (!body) {
      return {
        ok: false,
        summary: '参数不合法',
        content: '缺少或非法的 body 参数（1–20000 字符）。',
      };
    }
    let pageType: 'concept' | 'entity' | 'source' | 'synthesis' | 'report' = 'synthesis';
    if (args.pageType !== undefined) {
      const validType = validateKnowledgePageType(args.pageType);
      if (!validType) {
        return {
          ok: false,
          summary: '参数不合法',
          content: 'pageType 参数需为 concept、entity、source、synthesis 或 report。',
        };
      }
      pageType = validType;
    }
    let tags: string[] = [];
    if (args.tags !== undefined) {
      const validTags = validateKnowledgePageTags(args.tags);
      if (!validTags) {
        return {
          ok: false,
          summary: '参数不合法',
          content: 'tags 参数需为字符串数组，单个 1–32 字符，去重后最多 32 个。',
        };
      }
      tags = validTags;
    }
    await this.prisma.knowledgePage.create({
      data: {
        workspaceId: context.workspaceId,
        pageType,
        title,
        tags,
        status: 'active',
        body,
        sourceIds: [],
        sourceKey: null,
      },
    });
    return {
      ok: true,
      summary: '已保存知识页',
      content: `已保存到知识库页面（类型：${pageType}，标题：${title}）。`,
    };
  }
}
