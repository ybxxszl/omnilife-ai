import { Injectable } from '@nestjs/common';
import { Agent, Prisma } from '@prisma/client';

import { notFound, validationError } from '../errors';
import { PrismaService } from '../prisma.service';
import { validateAgentCreate, validateAgentPatch } from './agent-input';

export interface AgentView {
  id: string;
  slug: string;
  name: string;
  emoji: string;
  theme: string;
  isDefault: boolean;
}

/** 平台管理列表视图（含停用助手）：只给摘要与人格字数，不回传人格正文。 */
export interface AgentManageView extends AgentView {
  enabled: boolean;
  sortOrder: number;
  identityLength: number;
  soulLength: number;
  rulesLength: number;
  updatedAt: string;
}

/** 助手详情视图（编辑人格用）：含三段人格正文。 */
export interface AgentDetailView extends AgentView {
  enabled: boolean;
  sortOrder: number;
  identity: string;
  soul: string;
  rules: string;
  createdAt: string;
  updatedAt: string;
}

function toAgentView(row: Agent): AgentView {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    emoji: row.emoji,
    theme: row.theme,
    isDefault: row.isDefault,
  };
}

function toAgentManageView(row: Agent): AgentManageView {
  return {
    ...toAgentView(row),
    enabled: row.enabled,
    sortOrder: row.sortOrder,
    identityLength: row.identity.length,
    soulLength: row.soul.length,
    rulesLength: row.rules.length,
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toAgentDetailView(row: Agent): AgentDetailView {
  return {
    ...toAgentView(row),
    enabled: row.enabled,
    sortOrder: row.sortOrder,
    identity: row.identity,
    soul: row.soul,
    rules: row.rules,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function isUniqueConstraintError(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

function isMissingRecordError(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025';
}

@Injectable()
export class AgentService {
  constructor(private readonly prisma: PrismaService) {}

  /** 启用助手列表（按 sortOrder 升序）；只返回展示字段，不回传人格正文。 */
  async listAgents(workspaceId: string): Promise<{ agents: AgentView[] }> {
    const rows = await this.prisma.agent.findMany({
      where: { workspaceId, enabled: true },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    });
    return { agents: rows.map(toAgentView) };
  }

  /** 平台管理列表（REQ-20261231-manage-console，D-061）：含停用助手，不含人格正文。 */
  async listManageAgents(workspaceId: string): Promise<{ agents: AgentManageView[] }> {
    const rows = await this.prisma.agent.findMany({
      where: { workspaceId },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    });
    return { agents: rows.map(toAgentManageView) };
  }

  /** 助手详情：含 identity / soul / rules；不存在或他空间统一 404。 */
  async getAgent(workspaceId: string, id: string): Promise<{ agent: AgentDetailView }> {
    const row = await this.prisma.agent.findFirst({ where: { id, workspaceId } });
    if (!row) throw notFound();
    return { agent: toAgentDetailView(row) };
  }

  /** 创建自定义助手：非默认、enabled 默认 true、sortOrder 未指定时取当前空间最大 + 1。 */
  async createAgent(workspaceId: string, body: unknown): Promise<{ agent: AgentDetailView }> {
    const payload = validateAgentCreate(body);
    if (!payload) throw validationError();
    let sortOrder = payload.sortOrder;
    if (sortOrder === null) {
      const aggregate = await this.prisma.agent.aggregate({
        where: { workspaceId },
        _max: { sortOrder: true },
      });
      sortOrder = (aggregate._max.sortOrder ?? -1) + 1;
    }
    try {
      const row = await this.prisma.agent.create({
        data: {
          workspaceId,
          slug: payload.slug,
          name: payload.name,
          emoji: payload.emoji,
          theme: payload.theme,
          identity: payload.identity,
          soul: payload.soul,
          rules: payload.rules,
          enabled: payload.enabled,
          isDefault: false,
          sortOrder,
        },
      });
      return { agent: toAgentDetailView(row) };
    } catch (error) {
      // slug 空间内唯一：重复按参数不合法处理，不泄露已有助手内容
      if (isUniqueConstraintError(error)) throw validationError();
      throw error;
    }
  }

  /**
   * 部分更新助手：只改 name / emoji / theme / identity / soul / rules / enabled / sortOrder；
   * slug 与 isDefault 不可改（toolPolicy 走 /api/agents/:id/tool-policy），默认助手不可停用；不做硬删除。
   */
  async updateAgent(workspaceId: string, id: string, body: unknown): Promise<{ agent: AgentDetailView }> {
    const patch = validateAgentPatch(body);
    if (!patch) throw validationError();
    const existing = await this.prisma.agent.findFirst({ where: { id, workspaceId } });
    if (!existing) throw notFound();
    if (patch.enabled === false && existing.isDefault) throw validationError();
    try {
      const row = await this.prisma.agent.update({
        where: { id: existing.id },
        data: patch as Prisma.AgentUpdateInput,
      });
      return { agent: toAgentDetailView(row) };
    } catch (error) {
      if (isMissingRecordError(error)) throw notFound();
      throw error;
    }
  }
}
