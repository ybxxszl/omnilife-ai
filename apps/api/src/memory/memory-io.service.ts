import { promises as fs } from 'node:fs';
import type { Dirent } from 'node:fs';
import path from 'node:path';

import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { validationError } from '../errors';
import { PrismaService } from '../prisma.service';
import {
  buildExportPayload,
  buildImportPlan,
  ExportPayload,
  ImportExistingState,
  ImportReport,
  ImportReportItem,
  ImportSourceFile,
} from './memory-io';
import { validateDailyNoteDate } from './memory-input';

const SOURCE_DIR_MAX_CHARS = 1024;
const IMPORT_FILE_MAX_BYTES = 2_000_000;

interface AgentRef {
  id: string;
  slug: string;
  name: string;
}

interface ScanResult {
  files: ImportSourceFile[];
  preItems: ImportReportItem[];
}

type IgnoreFn = (source: string, reason: string, detail?: string) => void;

function asRecord(body: unknown): Record<string, unknown> {
  return (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
}

/** 校验导入源目录参数：必须是服务器本机绝对路径，不接受控制字符与超长值。 */
export function parseImportSourceDir(body: unknown): string {
  const payload = asRecord(body);
  const raw = payload.sourceDir;
  if (typeof raw !== 'string') throw validationError();
  const trimmed = raw.trim();
  if (trimmed.length < 1 || trimmed.length > SOURCE_DIR_MAX_CHARS) throw validationError();
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) throw validationError();
  if (!path.isAbsolute(trimmed)) throw validationError();
  return path.resolve(trimmed);
}

/** 校验覆盖更新开关（D-062）：缺省 false，必须是布尔，非布尔 400 VALIDATION_ERROR。 */
export function parseImportOverwrite(body: unknown): boolean {
  const payload = asRecord(body);
  const raw = payload.overwrite;
  if (raw === undefined) return false;
  if (typeof raw !== 'boolean') throw validationError();
  return raw;
}

@Injectable()
export class MemoryIoService {
  constructor(private readonly prisma: PrismaService) {}

  // ---------- 导入 ----------

  async dryRunImport(workspaceId: string, body: unknown): Promise<ImportReport> {
    return this.runImport(workspaceId, body, true);
  }

  async executeImport(workspaceId: string, body: unknown): Promise<ImportReport> {
    return this.runImport(workspaceId, body, false);
  }

  private async runImport(workspaceId: string, body: unknown, dryRun: boolean): Promise<ImportReport> {
    const sourceDir = parseImportSourceDir(body);
    const overwrite = parseImportOverwrite(body);
    const stat = await fs.stat(sourceDir).catch(() => null);
    if (!stat || !stat.isDirectory()) throw validationError();
    const realRoot = await fs.realpath(sourceDir).catch(() => null);
    if (!realRoot) throw validationError();

    const agents = await this.prisma.agent.findMany({
      where: { workspaceId },
      orderBy: [{ sortOrder: 'asc' }, { slug: 'asc' }],
    });
    const scan = await this.scanSourceDir(
      realRoot,
      agents.map((agent) => ({ id: agent.id, slug: agent.slug, name: agent.name })),
    );

    const [documentRows, knowledgeRows, noteRows, profile] = await Promise.all([
      this.prisma.memoryDocument.findMany({
        where: { workspaceId, sourceKey: { not: null } },
        select: { id: true, sourceKey: true },
      }),
      this.prisma.knowledgePage.findMany({
        where: { workspaceId, sourceKey: { not: null } },
        select: { id: true, sourceKey: true },
      }),
      this.prisma.dailyNote.findMany({ where: { workspaceId }, select: { agentId: true, date: true } }),
      this.prisma.userProfile.findUnique({ where: { workspaceId } }),
    ]);

    const documentIdBySourceKey: Record<string, string> = {};
    for (const row of documentRows) {
      if (typeof row.sourceKey === 'string') documentIdBySourceKey[row.sourceKey] = row.id;
    }
    const knowledgeIdBySourceKey: Record<string, string> = {};
    for (const row of knowledgeRows) {
      if (typeof row.sourceKey === 'string') knowledgeIdBySourceKey[row.sourceKey] = row.id;
    }

    const existing: ImportExistingState = {
      documentSourceKeys: new Set(Object.keys(documentIdBySourceKey)),
      knowledgeSourceKeys: new Set(Object.keys(knowledgeIdBySourceKey)),
      documentIdBySourceKey,
      knowledgeIdBySourceKey,
      dailyKeys: new Set(noteRows.map((row) => `${row.agentId}|${row.date}`)),
      userProfileContent: profile?.content ?? null,
    };

    const plan = buildImportPlan({ files: scan.files, preItems: scan.preItems, existing }, { dryRun, overwrite });
    plan.report.sourceDir = realRoot;
    if (dryRun) return plan.report;

    const ops: Prisma.PrismaPromise<unknown>[] = [];
    let documentIndex = -1;
    let knowledgeIndex = -1;
    let dailyIndex = -1;
    let documentDeleteIndex = -1;
    const documentUpdateIndices: number[] = [];
    const knowledgeUpdateIndices: number[] = [];
    if (plan.documents.length > 0) {
      documentIndex = ops.length;
      ops.push(
        this.prisma.memoryDocument.createMany({
          data: plan.documents.map((document) => ({ workspaceId, ...document })),
          skipDuplicates: true,
        }),
      );
    }
    for (const document of plan.documentsToUpdate) {
      documentUpdateIndices.push(ops.length);
      ops.push(
        this.prisma.memoryDocument.updateMany({
          where: { id: document.id, workspaceId },
          data: { title: document.title, content: document.content },
        }),
      );
    }
    if (plan.documentsToDelete.length > 0) {
      documentDeleteIndex = ops.length;
      ops.push(
        this.prisma.memoryDocument.deleteMany({
          where: { id: { in: plan.documentsToDelete }, workspaceId },
        }),
      );
    }
    if (plan.knowledgePages.length > 0) {
      knowledgeIndex = ops.length;
      ops.push(
        this.prisma.knowledgePage.createMany({
          data: plan.knowledgePages.map((page) => ({ workspaceId, ...page })),
          skipDuplicates: true,
        }),
      );
    }
    for (const page of plan.knowledgePagesToUpdate) {
      knowledgeUpdateIndices.push(ops.length);
      ops.push(
        this.prisma.knowledgePage.updateMany({
          where: { id: page.id, workspaceId },
          data: {
            pageType: page.pageType,
            title: page.title,
            tags: page.tags,
            status: page.status,
            body: page.body,
            sourceIds: page.sourceIds,
          },
        }),
      );
    }
    if (plan.dailyNotes.length > 0) {
      dailyIndex = ops.length;
      ops.push(
        this.prisma.dailyNote.createMany({
          data: plan.dailyNotes.map((note) => ({ workspaceId, ...note })),
          skipDuplicates: true,
        }),
      );
    }
    if (plan.userProfile) {
      const content = plan.userProfile.content;
      ops.push(
        this.prisma.userProfile.upsert({
          where: { workspaceId },
          create: { workspaceId, content },
          update: { content },
        }),
      );
    }
    if (ops.length > 0) {
      const results = await this.prisma.$transaction(ops);
      const insertedCount = (index: number): number => {
        if (index < 0) return 0;
        const result = results[index] as { count?: number } | null;
        return typeof result?.count === 'number' ? result.count : 0;
      };
      const updatedCount = (indices: number[]): number =>
        indices.reduce((sum, index) => sum + insertedCount(index), 0);
      // 并发导入时 skipDuplicates 实际插入可能少于计划数，摘要按实际写入数回报
      plan.report.summary.documentsCreated = insertedCount(documentIndex);
      plan.report.summary.documentsUpdated = updatedCount(documentUpdateIndices);
      plan.report.summary.documentsDeleted = insertedCount(documentDeleteIndex);
      plan.report.summary.knowledgePagesCreated = insertedCount(knowledgeIndex);
      plan.report.summary.knowledgePagesUpdated = updatedCount(knowledgeUpdateIndices);
      plan.report.summary.dailyNotesCreated = insertedCount(dailyIndex);
    }
    return plan.report;
  }

  /** 只读扫描源目录：只读取白名单文件，跳过符号链接与未知/排除项；不读取任何凭据与运行时数据。 */
  private async scanSourceDir(root: string, agents: AgentRef[]): Promise<ScanResult> {
    const files: ImportSourceFile[] = [];
    const preItems: ImportReportItem[] = [];
    const agentBySlug = new Map(agents.map((agent) => [agent.slug, agent]));
    const ignore: IgnoreFn = (source, reason, detail) => {
      preItems.push({ type: 'ignored', action: 'ignore', source, reason, detail });
    };
    const error: IgnoreFn = (source, reason, detail) => {
      preItems.push({ type: 'error', action: 'error', source, reason, detail });
    };

    const rootEntries = await this.readDir(root);
    if (!rootEntries) {
      error('.', 'READ_DIR_FAILED');
      return { files, preItems };
    }
    for (const entry of rootEntries) {
      const name = entry.name;
      if (entry.isSymbolicLink()) {
        ignore(name, 'SYMLINK_SKIPPED');
        continue;
      }
      if (name.startsWith('.')) {
        ignore(name, 'HIDDEN_SKIPPED');
        continue;
      }
      if (name === 'workspace' || /^workspace-[a-z0-9][a-z0-9-]*$/.test(name)) {
        if (!entry.isDirectory()) {
          ignore(name, 'UNEXPECTED_FILE');
          continue;
        }
        await this.scanAgentDir(root, name, agentBySlug, files, ignore, error);
        continue;
      }
      if (name === 'shared' && entry.isDirectory()) {
        await this.scanSharedDir(root, files, ignore, error);
        continue;
      }
      if (name === 'wiki' && entry.isDirectory()) {
        await this.scanWikiDir(root, files, ignore, error);
        continue;
      }
      ignore(name, 'OUT_OF_SCOPE');
    }
    return { files, preItems };
  }

  private async scanAgentDir(
    root: string,
    dirName: string,
    agentBySlug: Map<string, AgentRef>,
    files: ImportSourceFile[],
    ignore: IgnoreFn,
    error: IgnoreFn,
  ): Promise<void> {
    const slug = dirName === 'workspace' ? 'main' : dirName.slice('workspace-'.length);
    const agent = agentBySlug.get(slug);
    if (!agent) {
      ignore(dirName, 'UNKNOWN_AGENT', '目录对应的助手不在当前空间，未读取');
      return;
    }
    const entries = await this.readDir(path.join(root, dirName));
    if (!entries) {
      error(dirName, 'READ_DIR_FAILED');
      return;
    }
    for (const entry of entries) {
      const name = entry.name;
      const relPath = `${dirName}/${name}`;
      if (entry.isSymbolicLink()) {
        ignore(relPath, 'SYMLINK_SKIPPED');
        continue;
      }
      if (name.startsWith('.')) {
        ignore(relPath, 'HIDDEN_SKIPPED');
        continue;
      }
      if (name === 'MEMORY.md' && entry.isFile()) {
        const content = await this.readSourceFile(root, relPath, error);
        if (content !== null) {
          files.push({ kind: 'memory', relPath, content, agentSlug: slug, agentId: agent.id, agentName: agent.name });
        }
        continue;
      }
      if (name === 'USER.md' && entry.isFile()) {
        if (slug !== 'main') {
          ignore(relPath, 'USER_PROFILE_MAIN_ONLY', '仅导入 main 的 USER.md，其他助手差异人工确认');
          continue;
        }
        const content = await this.readSourceFile(root, relPath, error);
        if (content !== null) files.push({ kind: 'user', relPath, content });
        continue;
      }
      if (name === 'memory' && entry.isDirectory()) {
        const memoryEntries = await this.readDir(path.join(root, dirName, 'memory'));
        if (!memoryEntries) {
          error(relPath, 'READ_DIR_FAILED');
          continue;
        }
        for (const memoryEntry of memoryEntries) {
          const memoryRel = `${relPath}/${memoryEntry.name}`;
          if (memoryEntry.isSymbolicLink()) {
            ignore(memoryRel, 'SYMLINK_SKIPPED');
            continue;
          }
          if (memoryEntry.isDirectory()) {
            ignore(memoryRel, 'UNSUPPORTED_DIR', '只导入 memory/YYYY-MM-DD.md，子目录不导入');
            continue;
          }
          if (!memoryEntry.isFile()) {
            ignore(memoryRel, 'UNSUPPORTED_FILE');
            continue;
          }
          const date = memoryEntry.name.endsWith('.md') ? memoryEntry.name.slice(0, -3) : null;
          if (!date || !validateDailyNoteDate(date)) {
            ignore(memoryRel, 'UNSUPPORTED_FILE', '不是 YYYY-MM-DD.md 日记文件');
            continue;
          }
          const content = await this.readSourceFile(root, memoryRel, error);
          if (content !== null) {
            files.push({
              kind: 'daily',
              relPath: memoryRel,
              content,
              agentSlug: slug,
              agentId: agent.id,
              agentName: agent.name,
              date,
            });
          }
        }
        continue;
      }
      if (name === 'DREAMS.md') {
        ignore(relPath, 'EXCLUDED_BY_POLICY', '设计明确不导入 DREAMS.md');
        continue;
      }
      if (name === 'AGENTS.md') {
        ignore(relPath, 'OUT_OF_SCOPE', '助手规则由人格种子维护');
        continue;
      }
      ignore(relPath, 'OUT_OF_SCOPE', entry.isDirectory() ? '目录不导入' : undefined);
    }
  }

  private async scanSharedDir(
    root: string,
    files: ImportSourceFile[],
    ignore: IgnoreFn,
    error: IgnoreFn,
  ): Promise<void> {
    const entries = await this.readDir(path.join(root, 'shared'));
    if (!entries) {
      error('shared', 'READ_DIR_FAILED');
      return;
    }
    for (const entry of entries) {
      const relPath = `shared/${entry.name}`;
      if (entry.isSymbolicLink()) {
        ignore(relPath, 'SYMLINK_SKIPPED');
        continue;
      }
      if (entry.name.startsWith('.')) {
        ignore(relPath, 'HIDDEN_SKIPPED');
        continue;
      }
      if (entry.isDirectory()) {
        ignore(relPath, 'OUT_OF_SCOPE', '子目录不导入');
        continue;
      }
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.md')) {
        ignore(relPath, 'OUT_OF_SCOPE');
        continue;
      }
      const content = await this.readSourceFile(root, relPath, error);
      if (content !== null) files.push({ kind: 'shared', relPath, content });
    }
  }

  private async scanWikiDir(
    root: string,
    files: ImportSourceFile[],
    ignore: IgnoreFn,
    error: IgnoreFn,
  ): Promise<void> {
    const entries = await this.readDir(path.join(root, 'wiki'));
    if (!entries) {
      error('wiki', 'READ_DIR_FAILED');
      return;
    }
    for (const entry of entries) {
      const relPath = `wiki/${entry.name}`;
      if (entry.isSymbolicLink()) {
        ignore(relPath, 'SYMLINK_SKIPPED');
        continue;
      }
      if (entry.name === 'shared' && entry.isDirectory()) {
        await this.scanWikiSubdir(root, 'wiki/shared', files, ignore, error);
        continue;
      }
      ignore(relPath, 'OUT_OF_SCOPE');
    }
  }

  private async scanWikiSubdir(
    root: string,
    relDir: string,
    files: ImportSourceFile[],
    ignore: IgnoreFn,
    error: IgnoreFn,
  ): Promise<void> {
    const entries = await this.readDir(path.join(root, ...relDir.split('/')));
    if (!entries) {
      error(relDir, 'READ_DIR_FAILED');
      return;
    }
    for (const entry of entries) {
      const relPath = `${relDir}/${entry.name}`;
      if (entry.isSymbolicLink()) {
        ignore(relPath, 'SYMLINK_SKIPPED');
        continue;
      }
      if (entry.name.startsWith('.')) {
        ignore(relPath, 'HIDDEN_SKIPPED');
        continue;
      }
      if (entry.isDirectory()) {
        await this.scanWikiSubdir(root, relPath, files, ignore, error);
        continue;
      }
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.md')) {
        ignore(relPath, 'OUT_OF_SCOPE');
        continue;
      }
      const content = await this.readSourceFile(root, relPath, error);
      if (content !== null) files.push({ kind: 'knowledge', relPath, content });
    }
  }

  private async readDir(dir: string): Promise<Dirent[] | null> {
    try {
      const entries = await fs.readdir(dir, { withFileTypes: true });
      entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      return entries;
    } catch {
      return null;
    }
  }

  private async readSourceFile(root: string, relPath: string, error: IgnoreFn): Promise<string | null> {
    const absPath = path.resolve(root, ...relPath.split('/'));
    if (absPath !== root && !absPath.startsWith(root + path.sep)) {
      error(relPath, 'PATH_ESCAPE');
      return null;
    }
    try {
      const stat = await fs.lstat(absPath);
      if (!stat.isFile()) {
        error(relPath, 'NOT_A_FILE');
        return null;
      }
      if (stat.size > IMPORT_FILE_MAX_BYTES) {
        error(relPath, 'FILE_TOO_LARGE', `超过 ${IMPORT_FILE_MAX_BYTES} 字节`);
        return null;
      }
      return await fs.readFile(absPath, 'utf8');
    } catch {
      error(relPath, 'READ_FAILED');
      return null;
    }
  }

  // ---------- 导出 ----------

  async exportWorkspace(workspaceId: string): Promise<ExportPayload> {
    const [agents, documents, dailyNotes, knowledgePages, userProfile] = await Promise.all([
      this.prisma.agent.findMany({
        where: { workspaceId },
        orderBy: [{ sortOrder: 'asc' }, { slug: 'asc' }],
      }),
      this.prisma.memoryDocument.findMany({
        where: { workspaceId },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      }),
      this.prisma.dailyNote.findMany({
        where: { workspaceId },
        orderBy: [{ date: 'asc' }, { agentId: 'asc' }],
      }),
      this.prisma.knowledgePage.findMany({
        where: { workspaceId },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      }),
      this.prisma.userProfile.findUnique({ where: { workspaceId } }),
    ]);

    return buildExportPayload({
      agents: agents.map((agent) => ({
        id: agent.id,
        slug: agent.slug,
        name: agent.name,
        rules: agent.rules,
      })),
      documents: documents.map((document) => ({
        id: document.id,
        agentId: document.agentId,
        kind: document.kind,
        title: document.title,
        content: document.content,
        sourceKey: document.sourceKey,
      })),
      dailyNotes: dailyNotes.map((note) => ({
        agentId: note.agentId,
        date: note.date,
        content: note.content,
      })),
      knowledgePages: knowledgePages.map((page) => ({
        id: page.id,
        pageType: page.pageType,
        title: page.title,
        tags: page.tags,
        status: page.status,
        body: page.body,
        sourceIds: page.sourceIds,
        sourceKey: page.sourceKey,
        updatedAt: page.updatedAt,
      })),
      userProfile: userProfile ? { content: userProfile.content } : null,
    });
  }
}
