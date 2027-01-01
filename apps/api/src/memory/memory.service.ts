import { Inject, Injectable } from '@nestjs/common';
import {
  Agent,
  DailyNote,
  KnowledgePage,
  MemoryDocument,
  MemoryEntry,
  MemoryEntryKind,
  MemoryEntrySource,
  MemoryEntryStatus,
  MemoryPrivacyTier,
  Prisma,
} from '@prisma/client';

import { AppConfig } from '../config';
import { notFound, validationError } from '../errors';
import { PrismaService } from '../prisma.service';
import { APP_CONFIG } from '../tokens';
import { validateAgentId } from '../chat/chat-input';
import {
  KnowledgePageStatusValue,
  KnowledgePageTypeValue,
  MemoryDocumentKindValue,
  MemoryEntryKindValue,
  MemoryEntryStatusValue,
  MemoryPrivacyTierValue,
  MemoryTag,
  shanghaiDateString,
  shanghaiTimeString,
  validateConfidence,
  validateDailyNoteContent,
  validateDailyNoteDate,
  validateKnowledgePageBody,
  validateKnowledgePageSourceIds,
  validateKnowledgePageStatus,
  validateKnowledgePageTags,
  validateKnowledgePageTitle,
  validateKnowledgePageType,
  validateMemoryDocumentContent,
  validateMemoryDocumentKind,
  validateMemoryDocumentTitle,
  validateMemoryEntryContent,
  validateMemoryEntryKind,
  validateMemoryEntryStatus,
  validateMemoryPrivacyTier,
  validateMemoryQuery,
  validateMemoryTags,
  validateSourceKey,
  validateUserProfileContent,
} from './memory-input';
import { buildMemorySection, KnowledgePageCandidate, MemoryDocumentCandidate, MemoryEntryCandidate } from './memory-retrieval';

export interface MemoryEntryView {
  id: string;
  agentId: string | null;
  kind: MemoryEntryKindValue;
  content: string;
  tags: string[];
  privacyTier: MemoryPrivacyTierValue;
  source: string;
  confidence: number;
  status: MemoryEntryStatusValue;
  createdAt: string;
  updatedAt: string;
}

export interface MemoryDocumentView {
  id: string;
  agentId: string | null;
  kind: MemoryDocumentKindValue;
  title: string;
  content: string;
  sourceKey: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DailyNoteView {
  id: string;
  agentId: string;
  date: string;
  content: string;
  createdAt: string;
  updatedAt: string;
}

export interface KnowledgePageView {
  id: string;
  pageType: string;
  title: string;
  tags: string[];
  status: string;
  body: string;
  sourceIds: string[];
  sourceKey: string | null;
  createdAt: string;
  updatedAt: string;
}

/** 用户画像视图（D-062）：无记录时 content=''、updatedAt=null。 */
export interface UserProfileView {
  content: string;
  updatedAt: string | null;
}

function toEntryView(row: MemoryEntry): MemoryEntryView {
  return {
    id: row.id,
    agentId: row.agentId,
    kind: row.kind,
    content: row.content,
    tags: row.tags,
    privacyTier: row.privacyTier,
    source: row.source,
    confidence: row.confidence,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toDocumentView(row: MemoryDocument): MemoryDocumentView {
  return {
    id: row.id,
    agentId: row.agentId,
    kind: row.kind,
    title: row.title,
    content: row.content,
    sourceKey: row.sourceKey,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toDailyNoteView(row: DailyNote): DailyNoteView {
  return {
    id: row.id,
    agentId: row.agentId,
    date: row.date,
    content: row.content,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toKnowledgePageView(row: KnowledgePage): KnowledgePageView {
  return {
    id: row.id,
    pageType: row.pageType,
    title: row.title,
    tags: row.tags,
    status: row.status,
    body: row.body,
    sourceIds: row.sourceIds,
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

const ENTRIES_LIST_LIMIT = 200;
const RETRIEVAL_ENTRY_LIMIT = 200;
const RETRIEVAL_DOCUMENT_LIMIT = 20;
const RETRIEVAL_KNOWLEDGE_LIMIT = 100;
const KNOWLEDGE_PAGES_LIST_LIMIT = 200;

@Injectable()
export class MemoryService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  // ---------- 记忆条目 ----------

  async listEntries(workspaceId: string, query: Record<string, unknown>): Promise<{ entries: MemoryEntryView[] }> {
    const where: Prisma.MemoryEntryWhereInput = { workspaceId };

    const scope = query.scope;
    if (scope !== undefined) {
      if (scope !== 'all' && scope !== 'private' && scope !== 'shared') throw validationError();
    }
    const agentIdRaw = query.agentId;
    let agentId: string | undefined;
    if (agentIdRaw !== undefined) {
      const valid = validateAgentId(agentIdRaw);
      if (!valid) throw validationError();
      agentId = valid;
    }
    if (scope === 'shared') {
      if (agentId !== undefined) throw validationError();
      where.agentId = null;
      where.privacyTier = 'shared';
    } else if (scope === 'private') {
      where.agentId = agentId ?? { not: null };
      where.privacyTier = 'private';
    } else if (agentId !== undefined) {
      where.agentId = agentId;
    }

    if (query.status !== undefined) {
      const status = validateMemoryEntryStatus(query.status);
      if (!status) throw validationError();
      where.status = status;
    }
    if (query.kind !== undefined) {
      const kind = validateMemoryEntryKind(query.kind);
      if (!kind) throw validationError();
      where.kind = kind;
    }
    if (query.q !== undefined) {
      const q = validateMemoryQuery(query.q);
      if (q === null) throw validationError();
      if (q !== undefined) {
        where.OR = [
          { content: { contains: q, mode: 'insensitive' } },
          { tags: { has: q } },
        ];
      }
    }

    const rows = await this.prisma.memoryEntry.findMany({
      where,
      orderBy: [{ updatedAt: 'desc' }, { createdAt: 'desc' }],
      take: ENTRIES_LIST_LIMIT,
    });
    return { entries: rows.map(toEntryView) };
  }

  async createEntry(workspaceId: string, body: unknown): Promise<{ entry: MemoryEntryView }> {
    const payload = asRecord(body);
    const kind = validateMemoryEntryKind(payload.kind);
    if (!kind) throw validationError();
    const content = validateMemoryEntryContent(payload.content);
    if (!content) throw validationError();
    let tags: MemoryTag[] = [];
    if (payload.tags !== undefined) {
      const parsed = validateMemoryTags(payload.tags);
      if (!parsed) throw validationError();
      tags = parsed;
    }
    const confidence = payload.confidence === undefined ? 1 : validateConfidence(payload.confidence);
    if (confidence === null) throw validationError();

    const hasAgent = payload.agentId !== undefined && payload.agentId !== null;
    let privacyTier: MemoryPrivacyTierValue;
    if (payload.privacyTier === undefined) {
      privacyTier = hasAgent ? 'private' : 'shared';
    } else {
      const valid = validateMemoryPrivacyTier(payload.privacyTier);
      if (!valid) throw validationError();
      privacyTier = valid;
    }

    let agentId: string | null = null;
    if (privacyTier === 'shared') {
      if (hasAgent) throw validationError();
    } else {
      if (!hasAgent) throw validationError();
      agentId = await this.requireOwnedAgentId(workspaceId, payload.agentId);
    }

    const row = await this.prisma.memoryEntry.create({
      data: {
        workspaceId,
        agentId,
        kind: kind as MemoryEntryKind,
        content,
        tags,
        privacyTier: privacyTier as MemoryPrivacyTier,
        source: MemoryEntrySource.manual,
        confidence,
      },
    });
    return { entry: toEntryView(row) };
  }

  async updateEntry(workspaceId: string, id: string, body: unknown): Promise<{ entry: MemoryEntryView }> {
    const payload = asRecord(body);
    const data: Prisma.MemoryEntryUpdateInput = {};
    if (payload.content !== undefined) {
      const content = validateMemoryEntryContent(payload.content);
      if (!content) throw validationError();
      data.content = content;
    }
    if (payload.kind !== undefined) {
      const kind = validateMemoryEntryKind(payload.kind);
      if (!kind) throw validationError();
      data.kind = kind as MemoryEntryKind;
    }
    if (payload.tags !== undefined) {
      const tags = validateMemoryTags(payload.tags);
      if (!tags) throw validationError();
      data.tags = tags;
    }
    if (payload.status !== undefined) {
      const status = validateMemoryEntryStatus(payload.status);
      if (!status) throw validationError();
      data.status = status as MemoryEntryStatus;
    }
    if (payload.confidence !== undefined) {
      const confidence = validateConfidence(payload.confidence);
      if (confidence === null) throw validationError();
      data.confidence = confidence;
    }
    if (Object.keys(data).length === 0) throw validationError();

    try {
      const row = await this.prisma.memoryEntry.update({ where: { id, workspaceId }, data });
      return { entry: toEntryView(row) };
    } catch (error) {
      if (isMissingRecordError(error)) throw notFound();
      throw error;
    }
  }

  async deleteEntry(workspaceId: string, id: string): Promise<void> {
    const deleted = await this.prisma.memoryEntry.deleteMany({ where: { id, workspaceId } });
    if (deleted.count === 0) throw notFound();
  }

  // ---------- 记忆文档 ----------

  async listDocuments(
    workspaceId: string,
    query: Record<string, unknown>,
  ): Promise<{ documents: MemoryDocumentView[] }> {
    const where: Prisma.MemoryDocumentWhereInput = { workspaceId };
    if (query.kind !== undefined) {
      const kind = validateMemoryDocumentKind(query.kind);
      if (!kind) throw validationError();
      where.kind = kind;
    }
    if (query.agentId !== undefined) {
      const agentId = validateAgentId(query.agentId);
      if (!agentId) throw validationError();
      where.agentId = agentId;
    }
    const rows = await this.prisma.memoryDocument.findMany({
      where,
      orderBy: [{ updatedAt: 'desc' }, { createdAt: 'desc' }],
    });
    return { documents: rows.map(toDocumentView) };
  }

  async createDocument(workspaceId: string, body: unknown): Promise<{ document: MemoryDocumentView }> {
    const payload = asRecord(body);
    const kind = validateMemoryDocumentKind(payload.kind);
    if (!kind) throw validationError();
    const title = validateMemoryDocumentTitle(payload.title);
    if (!title) throw validationError();
    const content = validateMemoryDocumentContent(payload.content);
    if (!content) throw validationError();

    let sourceKey: string | null = null;
    if (payload.sourceKey !== undefined && payload.sourceKey !== null) {
      const valid = validateSourceKey(payload.sourceKey);
      if (!valid) throw validationError();
      sourceKey = valid;
    }

    const hasAgent = payload.agentId !== undefined && payload.agentId !== null;
    let agentId: string | null = null;
    if (kind === 'shared') {
      if (hasAgent) throw validationError();
    } else {
      if (!hasAgent) throw validationError();
      agentId = await this.requireOwnedAgentId(workspaceId, payload.agentId);
    }

    try {
      const row = await this.prisma.memoryDocument.create({
        data: { workspaceId, agentId, kind, title, content, sourceKey },
      });
      return { document: toDocumentView(row) };
    } catch (error) {
      // sourceKey 同空间唯一：重复按参数不合法处理，不泄露已有文档内容
      if (isUniqueConstraintError(error)) throw validationError();
      throw error;
    }
  }

  async updateDocument(workspaceId: string, id: string, body: unknown): Promise<{ document: MemoryDocumentView }> {
    const payload = asRecord(body);
    const data: Prisma.MemoryDocumentUpdateInput = {};
    if (payload.title !== undefined) {
      const title = validateMemoryDocumentTitle(payload.title);
      if (!title) throw validationError();
      data.title = title;
    }
    if (payload.content !== undefined) {
      const content = validateMemoryDocumentContent(payload.content);
      if (!content) throw validationError();
      data.content = content;
    }
    if (Object.keys(data).length === 0) throw validationError();

    try {
      const row = await this.prisma.memoryDocument.update({ where: { id, workspaceId }, data });
      return { document: toDocumentView(row) };
    } catch (error) {
      if (isMissingRecordError(error)) throw notFound();
      throw error;
    }
  }

  async deleteDocument(workspaceId: string, id: string): Promise<void> {
    const deleted = await this.prisma.memoryDocument.deleteMany({ where: { id, workspaceId } });
    if (deleted.count === 0) throw notFound();
  }

  // ---------- 每日日记（只追加） ----------

  async listDailyNotes(workspaceId: string, query: Record<string, unknown>): Promise<{ notes: DailyNoteView[] }> {
    const where: Prisma.DailyNoteWhereInput = { workspaceId };
    if (query.agentId !== undefined) {
      const agentId = validateAgentId(query.agentId);
      if (!agentId) throw validationError();
      where.agentId = agentId;
    }
    let from: string | undefined;
    let to: string | undefined;
    if (query.from !== undefined) {
      const valid = validateDailyNoteDate(query.from);
      if (!valid) throw validationError();
      from = valid;
    }
    if (query.to !== undefined) {
      const valid = validateDailyNoteDate(query.to);
      if (!valid) throw validationError();
      to = valid;
    }
    if (from && to && from > to) throw validationError();
    if (from || to) {
      where.date = { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) };
    }
    const rows = await this.prisma.dailyNote.findMany({
      where,
      orderBy: [{ date: 'desc' }],
    });
    return { notes: rows.map(toDailyNoteView) };
  }

  /** 追加当日日记：只追加不覆盖（记忆系统设计「日记只增不改」），用单条 upsert 保证并发不丢段。 */
  async appendDailyNote(workspaceId: string, body: unknown): Promise<{ note: DailyNoteView }> {
    const payload = asRecord(body);
    const agentId = await this.requireOwnedAgentId(workspaceId, payload.agentId);
    const content = validateDailyNoteContent(payload.content);
    if (!content) throw validationError();

    const now = new Date();
    const date = payload.date === undefined ? shanghaiDateString(now) : validateDailyNoteDate(payload.date);
    if (!date) throw validationError();

    const entry = `### ${shanghaiTimeString(now)}\n${content}`;
    const rows = await this.prisma.$queryRaw<DailyNote[]>`
      INSERT INTO "DailyNote" ("id", "workspaceId", "agentId", "date", "content", "createdAt", "updatedAt")
      VALUES (gen_random_uuid()::text, ${workspaceId}, ${agentId}, ${date}, ${entry}, ${now}, ${now})
      ON CONFLICT ("workspaceId", "agentId", "date")
      DO UPDATE SET
        "content" = CASE
          WHEN "DailyNote"."content" = '' THEN ${entry}
          ELSE "DailyNote"."content" || E'\n\n' || ${entry}
        END,
        "updatedAt" = ${now}
      RETURNING "id", "workspaceId", "agentId", "date", "content", "createdAt", "updatedAt"
    `;
    const row = rows[0];
    if (!row) throw new Error('追加日记未返回记录');
    return { note: toDailyNoteView(row) };
  }

  /**
   * 对话内「记住」指令（D-069）：在单个事务内写入当前助手私有记忆条目（kind=fact、source=manual、
   * sourceRef=会话 id）并追加当日日记（Asia/Shanghai，`### HH:mm` 分块，只追加不覆盖）。
   */
  async rememberExplicit(
    workspaceId: string,
    agentId: string,
    content: string,
    sourceRef: string,
  ): Promise<{ entryId: string }> {
    const now = new Date();
    const date = shanghaiDateString(now);
    const entry = `### ${shanghaiTimeString(now)}\n记住：${content}`;
    const created = await this.prisma.$transaction(async (tx) => {
      const row = await tx.memoryEntry.create({
        data: {
          workspaceId,
          agentId,
          kind: 'fact',
          content,
          tags: [],
          privacyTier: 'private',
          source: 'manual',
          sourceRef,
          confidence: 1,
        },
      });
      await tx.$queryRaw`
        INSERT INTO "DailyNote" ("id", "workspaceId", "agentId", "date", "content", "createdAt", "updatedAt")
        VALUES (gen_random_uuid()::text, ${workspaceId}, ${agentId}, ${date}, ${entry}, ${now}, ${now})
        ON CONFLICT ("workspaceId", "agentId", "date")
        DO UPDATE SET
          "content" = CASE
            WHEN "DailyNote"."content" = '' THEN ${entry}
            ELSE "DailyNote"."content" || E'\n\n' || ${entry}
          END,
          "updatedAt" = ${now}
      `;
      return row;
    });
    return { entryId: created.id };
  }

  // ---------- 知识库页面 ----------

  async listKnowledgePages(
    workspaceId: string,
    query: Record<string, unknown>,
  ): Promise<{ pages: KnowledgePageView[] }> {
    const where: Prisma.KnowledgePageWhereInput = { workspaceId };
    if (query.pageType !== undefined) {
      const pageType = validateKnowledgePageType(query.pageType);
      if (!pageType) throw validationError();
      where.pageType = pageType;
    }
    if (query.status !== undefined) {
      const status = validateKnowledgePageStatus(query.status);
      if (!status) throw validationError();
      where.status = status;
    }
    if (query.q !== undefined) {
      const q = validateMemoryQuery(query.q);
      if (q === null) throw validationError();
      if (q !== undefined) {
        where.OR = [
          { title: { contains: q, mode: 'insensitive' } },
          { body: { contains: q, mode: 'insensitive' } },
          { tags: { has: q } },
        ];
      }
    }
    const rows = await this.prisma.knowledgePage.findMany({
      where,
      orderBy: [{ updatedAt: 'desc' }, { createdAt: 'desc' }],
      take: KNOWLEDGE_PAGES_LIST_LIMIT,
    });
    return { pages: rows.map(toKnowledgePageView) };
  }

  async createKnowledgePage(workspaceId: string, body: unknown): Promise<{ page: KnowledgePageView }> {
    const payload = asRecord(body);
    const pageType: KnowledgePageTypeValue | null = validateKnowledgePageType(payload.pageType);
    if (!pageType) throw validationError();
    const title = validateKnowledgePageTitle(payload.title);
    if (!title) throw validationError();
    const content = validateKnowledgePageBody(payload.body);
    if (!content) throw validationError();

    let tags: string[] = [];
    if (payload.tags !== undefined) {
      const parsed = validateKnowledgePageTags(payload.tags);
      if (!parsed) throw validationError();
      tags = parsed;
    }
    let status: KnowledgePageStatusValue = 'active';
    if (payload.status !== undefined) {
      const parsed = validateKnowledgePageStatus(payload.status);
      if (!parsed) throw validationError();
      status = parsed;
    }
    let sourceIds: string[] = [];
    if (payload.sourceIds !== undefined) {
      const parsed = validateKnowledgePageSourceIds(payload.sourceIds);
      if (!parsed) throw validationError();
      sourceIds = parsed;
    }
    let sourceKey: string | null = null;
    if (payload.sourceKey !== undefined && payload.sourceKey !== null) {
      const valid = validateSourceKey(payload.sourceKey);
      if (!valid) throw validationError();
      sourceKey = valid;
    }

    try {
      const row = await this.prisma.knowledgePage.create({
        data: { workspaceId, pageType, title, tags, status, body: content, sourceIds, sourceKey },
      });
      return { page: toKnowledgePageView(row) };
    } catch (error) {
      // sourceKey 同空间唯一：重复按参数不合法处理，不泄露已有页面内容
      if (isUniqueConstraintError(error)) throw validationError();
      throw error;
    }
  }

  async updateKnowledgePage(
    workspaceId: string,
    id: string,
    body: unknown,
  ): Promise<{ page: KnowledgePageView }> {
    const payload = asRecord(body);
    const data: Prisma.KnowledgePageUpdateInput = {};
    if (payload.pageType !== undefined) {
      const pageType = validateKnowledgePageType(payload.pageType);
      if (!pageType) throw validationError();
      data.pageType = pageType;
    }
    if (payload.title !== undefined) {
      const title = validateKnowledgePageTitle(payload.title);
      if (!title) throw validationError();
      data.title = title;
    }
    if (payload.body !== undefined) {
      const content = validateKnowledgePageBody(payload.body);
      if (!content) throw validationError();
      data.body = content;
    }
    if (payload.tags !== undefined) {
      const tags = validateKnowledgePageTags(payload.tags);
      if (!tags) throw validationError();
      data.tags = tags;
    }
    if (payload.status !== undefined) {
      const status = validateKnowledgePageStatus(payload.status);
      if (!status) throw validationError();
      data.status = status;
    }
    if (payload.sourceIds !== undefined) {
      const sourceIds = validateKnowledgePageSourceIds(payload.sourceIds);
      if (!sourceIds) throw validationError();
      data.sourceIds = sourceIds;
    }
    if (Object.keys(data).length === 0) throw validationError();

    try {
      const row = await this.prisma.knowledgePage.update({ where: { id, workspaceId }, data });
      return { page: toKnowledgePageView(row) };
    } catch (error) {
      if (isMissingRecordError(error)) throw notFound();
      throw error;
    }
  }

  async deleteKnowledgePage(workspaceId: string, id: string): Promise<void> {
    const deleted = await this.prisma.knowledgePage.deleteMany({ where: { id, workspaceId } });
    if (deleted.count === 0) throw notFound();
  }

  // ---------- 用户画像（D-062） ----------

  async getUserProfile(workspaceId: string): Promise<{ profile: UserProfileView }> {
    const row = await this.prisma.userProfile.findUnique({ where: { workspaceId } });
    return {
      profile: {
        content: row?.content ?? '',
        updatedAt: row ? row.updatedAt.toISOString() : null,
      },
    };
  }

  /** 更新用户画像：允许空串清空；保存后对话上下文注入立即使用新内容。 */
  async updateUserProfile(workspaceId: string, body: unknown): Promise<{ profile: UserProfileView }> {
    const payload = asRecord(body);
    const content = validateUserProfileContent(payload.content);
    if (content === null) throw validationError();
    const row = await this.prisma.userProfile.upsert({
      where: { workspaceId },
      create: { workspaceId, content },
      update: { content },
    });
    return {
      profile: {
        content: row.content,
        updatedAt: row.updatedAt.toISOString(),
      },
    };
  }

  // ---------- 对话上下文注入 ----------

  /**
   * 为对话装配 `# 记忆` 分区（D-051）：范围 = 当前助手私有 + 共享；不读其他助手的私有记忆。
   * 无内容或预算为 0 时返回空串。
   */
  async buildMemoryContext(input: {
    workspaceId: string;
    agentId: string;
    query: string;
    budgetChars?: number;
  }): Promise<string> {
    const budget = input.budgetChars ?? this.config.contextMemoryBudgetChars;
    if (budget <= 0) return '';

    const [entryRows, noteRows, documentRows, knowledgeRows] = await Promise.all([
      this.prisma.memoryEntry.findMany({
        where: {
          workspaceId: input.workspaceId,
          status: 'active',
          OR: [{ agentId: input.agentId, privacyTier: 'private' }, { agentId: null, privacyTier: 'shared' }],
        },
        orderBy: [{ updatedAt: 'desc' }],
        take: RETRIEVAL_ENTRY_LIMIT,
      }),
      this.prisma.dailyNote.findMany({
        where: { workspaceId: input.workspaceId, agentId: input.agentId },
        orderBy: [{ date: 'desc' }],
        take: 2,
      }),
      this.prisma.memoryDocument.findMany({
        where: {
          workspaceId: input.workspaceId,
          OR: [{ kind: 'memory', agentId: input.agentId }, { kind: 'shared', agentId: null }],
        },
        orderBy: [{ updatedAt: 'desc' }],
        take: RETRIEVAL_DOCUMENT_LIMIT,
      }),
      this.prisma.knowledgePage.findMany({
        where: { workspaceId: input.workspaceId, status: 'active' },
        orderBy: [{ updatedAt: 'desc' }],
        take: RETRIEVAL_KNOWLEDGE_LIMIT,
      }),
    ]);

    const entries: MemoryEntryCandidate[] = entryRows.map((row) => ({
      id: row.id,
      agentId: row.agentId,
      content: row.content,
      tags: row.tags,
      privacyTier: row.privacyTier,
      updatedAt: row.updatedAt,
    }));
    const documents: MemoryDocumentCandidate[] = documentRows.map((row) => ({
      id: row.id,
      agentId: row.agentId,
      kind: row.kind,
      title: row.title,
      content: row.content,
      updatedAt: row.updatedAt,
    }));
    const knowledgePages: KnowledgePageCandidate[] = knowledgeRows.map((row) => ({
      id: row.id,
      title: row.title,
      pageType: row.pageType,
      tags: row.tags,
      body: row.body,
      updatedAt: row.updatedAt,
    }));

    return buildMemorySection({
      entries,
      dailyNotes: noteRows.map((row) => ({ date: row.date, content: row.content })),
      documents,
      knowledgePages,
      query: input.query,
      budgetChars: budget,
    });
  }

  private async requireOwnedAgentId(workspaceId: string, raw: unknown): Promise<string> {
    const agentId = validateAgentId(raw);
    if (!agentId) throw validationError();
    const agent: Agent | null = await this.prisma.agent.findFirst({ where: { id: agentId, workspaceId } });
    if (!agent) throw validationError();
    return agent.id;
  }
}
