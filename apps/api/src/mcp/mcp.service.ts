import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { AppConfig } from '../config';
import { notFound, upstreamError, validationError } from '../errors';
import { logError } from '../observability/logger';
import { PrismaService } from '../prisma.service';
import { APP_CONFIG } from '../tokens';
import { ToolDefinition } from '../tools/tool-registry';
import { McpClientError, McpEndpoint, McpRemoteTool, McpToolCallResult, callMcpTool, fetchMcpTools } from './mcp-client';
import {
  MCP_TOOLS_CACHE_TTL_MS,
  sanitizeMcpToolName,
  validateMcpServerCreate,
  validateMcpServerPatch,
} from './mcp-input';

export interface McpServerView {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
  /** 是否已配置令牌；永不返回令牌值本身。 */
  hasToken: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface McpServerToolView {
  name: string;
  remoteName: string;
  description: string;
  kind: 'write';
}

export interface McpProbeView {
  server: McpServerView;
  tools: McpServerToolView[];
}

interface McpServerRow {
  id: string;
  name: string;
  url: string;
  token: string | null;
  enabled: boolean;
  createdAt: Date;
  updatedAt: Date;
}

function toServerView(row: McpServerRow): McpServerView {
  return {
    id: row.id,
    name: row.name,
    url: row.url,
    enabled: row.enabled,
    hasToken: row.token !== null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function isUniqueConstraintError(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

/** 把远程工具映射为带命名空间的外部工具定义（kind 一律 write；同服务内重名跳过）。 */
export function mapMcpRemoteTools(serverName: string, remoteTools: McpRemoteTool[]): ToolDefinition[] {
  const seen = new Set<string>();
  const result: ToolDefinition[] = [];
  for (const tool of remoteTools) {
    const name = sanitizeMcpToolName(serverName, tool.remoteName);
    if (seen.has(name)) continue;
    seen.add(name);
    result.push({
      name,
      description: tool.description,
      kind: 'write',
      parameters: tool.inputSchema,
      mcp: { serverName, remoteName: tool.remoteName },
    });
  }
  return result;
}

/**
 * MCP 服务（REQ-20261231-mcp，D-060）：
 * McpServer 配置 CRUD、远程工具探测、启用服务的工具发现（进程内缓存 60 秒）与调用。
 * 令牌只写不读：不进入接口响应、日志与错误信息。
 */
@Injectable()
export class McpService {
  private readonly toolsCache = new Map<string, { tools: McpRemoteTool[]; expiresAt: number }>();

  constructor(
    private readonly prisma: PrismaService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async listServers(workspaceId: string): Promise<McpServerView[]> {
    const rows = await this.prisma.mcpServer.findMany({
      where: { workspaceId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map(toServerView);
  }

  async createServer(workspaceId: string, body: unknown): Promise<McpServerView> {
    const input = validateMcpServerCreate(body);
    if (!input) throw validationError();
    const existing = await this.prisma.mcpServer.findFirst({
      where: { workspaceId, name: input.name },
      select: { id: true },
    });
    if (existing) throw validationError();
    try {
      const created = await this.prisma.mcpServer.create({
        data: {
          workspaceId,
          name: input.name,
          url: input.url,
          token: input.token,
          enabled: input.enabled,
        },
      });
      return toServerView(created);
    } catch (error) {
      if (isUniqueConstraintError(error)) throw validationError();
      throw error;
    }
  }

  async updateServer(workspaceId: string, id: string, body: unknown): Promise<McpServerView> {
    const patch = validateMcpServerPatch(body);
    if (!patch) throw validationError();
    const server = await this.prisma.mcpServer.findFirst({ where: { id, workspaceId } });
    if (!server) throw notFound();
    if (patch.name !== undefined && patch.name !== server.name) {
      const conflict = await this.prisma.mcpServer.findFirst({
        where: { workspaceId, name: patch.name, NOT: { id: server.id } },
        select: { id: true },
      });
      if (conflict) throw validationError();
    }
    const data: Prisma.McpServerUpdateInput = {};
    if (patch.name !== undefined) data.name = patch.name;
    if (patch.url !== undefined) data.url = patch.url;
    if (patch.enabled !== undefined) data.enabled = patch.enabled;
    if (patch.token !== undefined) data.token = patch.token;
    try {
      const updated = await this.prisma.mcpServer.update({ where: { id: server.id }, data });
      this.invalidate(server.id);
      return toServerView(updated);
    } catch (error) {
      if (isUniqueConstraintError(error)) throw validationError();
      throw error;
    }
  }

  async deleteServer(workspaceId: string, id: string): Promise<void> {
    const server = await this.prisma.mcpServer.findFirst({
      where: { id, workspaceId },
      select: { id: true },
    });
    if (!server) throw notFound();
    await this.prisma.mcpServer.delete({ where: { id: server.id } });
    this.invalidate(server.id);
  }

  /** 实时探测：连接远程 MCP 服务并返回命名空间工具清单；失败统一 502 UPSTREAM_ERROR（不泄露令牌与细节）。 */
  async probeServer(workspaceId: string, id: string): Promise<McpProbeView> {
    const server = await this.prisma.mcpServer.findFirst({ where: { id, workspaceId } });
    if (!server) throw notFound();
    let remoteTools: McpRemoteTool[];
    try {
      remoteTools = await fetchMcpTools(this.endpoint(server));
    } catch (error) {
      logError('mcp.discovery_failed', {
        message: `MCP 工具发现失败 ${server.name} ${error instanceof Error ? error.name : 'UnknownError'}`,
        server: server.name,
        errorName: error instanceof Error ? error.name : 'UnknownError',
      });
      throw upstreamError();
    }
    this.toolsCache.set(server.id, { tools: remoteTools, expiresAt: Date.now() + MCP_TOOLS_CACHE_TTL_MS });
    const mapped = mapMcpRemoteTools(server.name, remoteTools);
    return {
      server: toServerView(server),
      tools: mapped.map((tool) => ({
        name: tool.name,
        remoteName: tool.mcp?.remoteName ?? tool.name,
        description: tool.description,
        kind: 'write' as const,
      })),
    };
  }

  /**
   * 解析当前空间启用服务的 MCP 工具（仅在 MCP_ENABLED=true 时；单个服务发现失败只跳过并记日志）。
   * 结果按服务缓存 60 秒，服务新增/修改/删除时失效。
   */
  async resolveMcpTools(workspaceId: string): Promise<ToolDefinition[]> {
    if (!this.config.mcpEnabled) return [];
    const servers = await this.prisma.mcpServer.findMany({
      where: { workspaceId, enabled: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    const result: ToolDefinition[] = [];
    for (const server of servers) {
      const remoteTools = await this.getServerTools(server);
      if (!remoteTools) continue;
      result.push(...mapMcpRemoteTools(server.name, remoteTools));
    }
    return result;
  }

  /** 调用外部工具：服务不存在或已禁用抛 unavailable；协议/网络/超时错误抛 McpClientError；中止抛 ChatAbortedError。 */
  async callTool(
    workspaceId: string,
    serverName: string,
    remoteName: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<McpToolCallResult> {
    const server = await this.prisma.mcpServer.findFirst({
      where: { workspaceId, name: serverName, enabled: true },
    });
    if (!server) throw new McpClientError('unavailable');
    return callMcpTool(this.endpoint(server), remoteName, args, signal);
  }

  private async getServerTools(server: McpServerRow): Promise<McpRemoteTool[] | null> {
    const cached = this.toolsCache.get(server.id);
    if (cached && cached.expiresAt > Date.now()) return cached.tools;
    try {
      const tools = await fetchMcpTools(this.endpoint(server));
      this.toolsCache.set(server.id, { tools, expiresAt: Date.now() + MCP_TOOLS_CACHE_TTL_MS });
      return tools;
    } catch (error) {
      logError('mcp.discovery_failed', {
        message: `MCP 工具发现失败 ${server.name} ${error instanceof Error ? error.name : 'UnknownError'}`,
        server: server.name,
        errorName: error instanceof Error ? error.name : 'UnknownError',
      });
      return null;
    }
  }

  private endpoint(server: { name: string; url: string; token: string | null }): McpEndpoint {
    return { name: server.name, url: server.url, token: server.token, timeoutMs: this.config.mcpTimeoutMs };
  }

  private invalidate(serverId: string): void {
    this.toolsCache.delete(serverId);
  }
}
