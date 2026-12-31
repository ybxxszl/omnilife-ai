import { Inject, Injectable } from '@nestjs/common';
import { Prisma, Skill } from '@prisma/client';

import { AppConfig } from '../config';
import { notFound, validationError } from '../errors';
import { PrismaService } from '../prisma.service';
import { APP_CONFIG } from '../tokens';
import { validateAgentId } from '../chat/chat-input';
import {
  validateSkillAttachments,
  validateSkillContent,
  validateSkillDescription,
  validateSkillEnabled,
  validateSkillEnabledQuery,
  validateSkillName,
  validateSkillQuery,
  validateSkillSlug,
  validateSkillSourceKey,
} from './skills-input';
import { buildSkillsSection, SkillCandidate } from './skills-retrieval';

export interface SkillSummaryView {
  id: string;
  agentId: string | null;
  slug: string;
  name: string;
  description: string;
  attachmentCount: number;
  enabled: boolean;
  sourceKey: string | null;
  contentLength: number;
  createdAt: string;
  updatedAt: string;
}

export interface SkillView {
  id: string;
  agentId: string | null;
  slug: string;
  name: string;
  description: string;
  content: string;
  attachments: string[];
  enabled: boolean;
  sourceKey: string | null;
  createdAt: string;
  updatedAt: string;
}

function toSummaryView(row: Skill): SkillSummaryView {
  return {
    id: row.id,
    agentId: row.agentId,
    slug: row.slug,
    name: row.name,
    description: row.description,
    attachmentCount: row.attachments.length,
    enabled: row.enabled,
    sourceKey: row.sourceKey,
    contentLength: row.content.length,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toSkillView(row: Skill): SkillView {
  return {
    id: row.id,
    agentId: row.agentId,
    slug: row.slug,
    name: row.name,
    description: row.description,
    content: row.content,
    attachments: row.attachments,
    enabled: row.enabled,
    sourceKey: row.sourceKey,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function asRecord(body: unknown): Record<string, unknown> {
  return (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
}

function isUniqueConstraintError(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

function isMissingRecordError(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025';
}

const SKILLS_LIST_LIMIT = 500;

@Injectable()
export class SkillsService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  // ---------- 技能 CRUD ----------

  async listSkills(workspaceId: string, query: Record<string, unknown>): Promise<{ skills: SkillSummaryView[] }> {
    const where: Prisma.SkillWhereInput = { workspaceId };

    const scope = query.scope;
    if (scope !== undefined && scope !== 'all' && scope !== 'global' && scope !== 'agent') {
      throw validationError();
    }
    let agentId: string | undefined;
    if (query.agentId !== undefined) {
      const valid = validateAgentId(query.agentId);
      if (!valid) throw validationError();
      agentId = valid;
    }
    if (scope === 'global') {
      if (agentId !== undefined) throw validationError();
      where.agentId = null;
    } else if (scope === 'agent') {
      where.agentId = agentId ?? { not: null };
    } else if (agentId !== undefined) {
      where.agentId = agentId;
    }

    if (query.enabled !== undefined) {
      const enabled = validateSkillEnabledQuery(query.enabled);
      if (enabled === null) throw validationError();
      where.enabled = enabled;
    }
    if (query.q !== undefined) {
      const q = validateSkillQuery(query.q);
      if (q === null) throw validationError();
      if (q !== undefined) {
        where.OR = [
          { name: { contains: q, mode: 'insensitive' } },
          { slug: { contains: q, mode: 'insensitive' } },
          { description: { contains: q, mode: 'insensitive' } },
        ];
      }
    }

    const rows = await this.prisma.skill.findMany({
      where,
      orderBy: [{ agentId: 'asc' }, { slug: 'asc' }],
      take: SKILLS_LIST_LIMIT,
    });
    return { skills: rows.map(toSummaryView) };
  }

  /** 按需读取：返回完整正文与附件清单；不存在或属于其他空间统一 404。 */
  async getSkill(workspaceId: string, id: string): Promise<{ skill: SkillView }> {
    const row = await this.prisma.skill.findFirst({ where: { id, workspaceId } });
    if (!row) throw notFound();
    return { skill: toSkillView(row) };
  }

  async createSkill(workspaceId: string, body: unknown): Promise<{ skill: SkillView }> {
    const payload = asRecord(body);
    const slug = validateSkillSlug(payload.slug);
    if (!slug) throw validationError();
    const name = validateSkillName(payload.name);
    if (!name) throw validationError();
    const description = validateSkillDescription(payload.description);
    if (!description) throw validationError();
    const content = validateSkillContent(payload.content);
    if (!content) throw validationError();

    let attachments: string[] = [];
    if (payload.attachments !== undefined) {
      const parsed = validateSkillAttachments(payload.attachments);
      if (!parsed) throw validationError();
      attachments = parsed;
    }
    let enabled = true;
    if (payload.enabled !== undefined) {
      const parsed = validateSkillEnabled(payload.enabled);
      if (parsed === null) throw validationError();
      enabled = parsed;
    }
    let sourceKey: string | null = null;
    if (payload.sourceKey !== undefined && payload.sourceKey !== null) {
      const valid = validateSkillSourceKey(payload.sourceKey);
      if (!valid) throw validationError();
      sourceKey = valid;
    }

    let agentId: string | null = null;
    if (payload.agentId !== undefined && payload.agentId !== null) {
      agentId = await this.requireOwnedAgentId(workspaceId, payload.agentId);
    }

    try {
      const row = await this.prisma.skill.create({
        data: { workspaceId, agentId, slug, name, description, content, attachments, enabled, sourceKey },
      });
      return { skill: toSkillView(row) };
    } catch (error) {
      // sourceKey 同空间唯一、同范围 slug 部分唯一索引：重复按参数不合法处理，不泄露已有技能内容
      if (isUniqueConstraintError(error)) throw validationError();
      throw error;
    }
  }

  /** 部分更新：只改 name / description / content / attachments / enabled；slug、sourceKey、agentId 不可改。 */
  async updateSkill(workspaceId: string, id: string, body: unknown): Promise<{ skill: SkillView }> {
    const payload = asRecord(body);
    const data: Prisma.SkillUpdateInput = {};
    if (payload.name !== undefined) {
      const name = validateSkillName(payload.name);
      if (!name) throw validationError();
      data.name = name;
    }
    if (payload.description !== undefined) {
      const description = validateSkillDescription(payload.description);
      if (!description) throw validationError();
      data.description = description;
    }
    if (payload.content !== undefined) {
      const content = validateSkillContent(payload.content);
      if (!content) throw validationError();
      data.content = content;
    }
    if (payload.attachments !== undefined) {
      const attachments = validateSkillAttachments(payload.attachments);
      if (!attachments) throw validationError();
      data.attachments = attachments;
    }
    if (payload.enabled !== undefined) {
      const enabled = validateSkillEnabled(payload.enabled);
      if (enabled === null) throw validationError();
      data.enabled = enabled;
    }
    if (Object.keys(data).length === 0) throw validationError();

    try {
      const row = await this.prisma.skill.update({ where: { id, workspaceId }, data });
      return { skill: toSkillView(row) };
    } catch (error) {
      if (isMissingRecordError(error)) throw notFound();
      throw error;
    }
  }

  async deleteSkill(workspaceId: string, id: string): Promise<void> {
    const deleted = await this.prisma.skill.deleteMany({ where: { id, workspaceId } });
    if (deleted.count === 0) throw notFound();
  }

  // ---------- 对话上下文注入 ----------

  /**
   * 为对话装配 `# 技能` 分区（D-057）：只读当前空间启用的技能（全局 + 当前助手），
   * 同 slug 时助手级覆盖全局；预算为 0 或无可用技能时返回空串。
   */
  async buildSkillsContext(input: {
    workspaceId: string;
    agentId: string;
    query: string;
    budgetChars?: number;
    directoryOnly?: boolean;
  }): Promise<string> {
    const budget = input.budgetChars ?? this.config.contextSkillsBudgetChars;
    if (budget <= 0) return '';

    const rows = await this.prisma.skill.findMany({
      where: {
        workspaceId: input.workspaceId,
        enabled: true,
        OR: [{ agentId: null }, { agentId: input.agentId }],
      },
      orderBy: [{ slug: 'asc' }, { id: 'asc' }],
    });
    // 同 slug 优先取当前助手的版本（全局与助手级可同名，上下文不重复列出）
    const bySlug = new Map<string, Skill>();
    for (const row of rows) {
      const existing = bySlug.get(row.slug);
      if (!existing || (existing.agentId === null && row.agentId !== null)) bySlug.set(row.slug, row);
    }
    const skills: SkillCandidate[] = [...bySlug.values()].map((row) => ({
      id: row.id,
      agentId: row.agentId,
      slug: row.slug,
      name: row.name,
      description: row.description,
      content: row.content,
    }));
    return buildSkillsSection({
      skills,
      query: input.query,
      budgetChars: budget,
      directoryOnly: input.directoryOnly === true,
    });
  }

  private async requireOwnedAgentId(workspaceId: string, raw: unknown): Promise<string> {
    const agentId = validateAgentId(raw);
    if (!agentId) throw validationError();
    const agent = await this.prisma.agent.findFirst({ where: { id: agentId, workspaceId } });
    if (!agent) throw validationError();
    return agent.id;
  }
}
