import { promises as fs } from 'node:fs';
import type { Dirent } from 'node:fs';
import path from 'node:path';

import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { validationError } from '../errors';
import { parseImportOverwrite, parseImportSourceDir } from '../memory/memory-io.service';
import { PrismaService } from '../prisma.service';
import {
  buildSkillImportPlan,
  SkillExistingState,
  SkillImportReport,
  SkillImportReportItem,
  SkillSourceFile,
  SKILL_IMPORT_FILE_MAX_BYTES,
} from './skills-io';

interface AgentRef {
  id: string;
  slug: string;
  name: string;
}

interface ScanResult {
  files: SkillSourceFile[];
  preItems: SkillImportReportItem[];
}

type IgnoreFn = (source: string, reason: string, detail?: string) => void;

@Injectable()
export class SkillsIoService {
  constructor(private readonly prisma: PrismaService) {}

  async dryRunImport(workspaceId: string, body: unknown): Promise<SkillImportReport> {
    return this.runImport(workspaceId, body, true);
  }

  async executeImport(workspaceId: string, body: unknown): Promise<SkillImportReport> {
    return this.runImport(workspaceId, body, false);
  }

  private async runImport(workspaceId: string, body: unknown, dryRun: boolean): Promise<SkillImportReport> {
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
      new Map(agents.map((agent) => [agent.slug, { id: agent.id, slug: agent.slug, name: agent.name }])),
    );

    const existingRows = await this.prisma.skill.findMany({
      where: { workspaceId },
      select: { id: true, sourceKey: true, agentId: true, slug: true },
    });
    const skillIdBySourceKey: Record<string, string> = {};
    for (const row of existingRows) {
      if (typeof row.sourceKey === 'string') skillIdBySourceKey[row.sourceKey] = row.id;
    }
    const existing: SkillExistingState = {
      sourceKeys: new Set(Object.keys(skillIdBySourceKey)),
      scopedSlugs: new Set(existingRows.map((row) => `${row.agentId ?? ''}|${row.slug}`)),
      skillIdBySourceKey,
    };

    const plan = buildSkillImportPlan({ files: scan.files, preItems: scan.preItems, existing }, { dryRun, overwrite });
    plan.report.sourceDir = realRoot;
    if (dryRun) return plan.report;

    const ops: Prisma.PrismaPromise<unknown>[] = [];
    let createIndex = -1;
    const updateIndices: number[] = [];
    if (plan.skills.length > 0) {
      createIndex = ops.length;
      ops.push(
        this.prisma.skill.createMany({
          data: plan.skills.map((skill) => ({ workspaceId, ...skill })),
          skipDuplicates: true,
        }),
      );
    }
    for (const update of plan.skillsToUpdate) {
      updateIndices.push(ops.length);
      ops.push(
        this.prisma.skill.updateMany({
          where: { id: update.id, workspaceId },
          data: {
            name: update.name,
            description: update.description,
            content: update.content,
            attachments: update.attachments,
          },
        }),
      );
    }
    if (ops.length > 0) {
      const results = await this.prisma.$transaction(ops);
      const countAt = (index: number): number => {
        if (index < 0) return 0;
        const result = results[index] as { count?: number } | null;
        return typeof result?.count === 'number' ? result.count : 0;
      };
      // 并发导入时 skipDuplicates 实际插入可能少于计划数，摘要按实际写入数回报
      plan.report.summary.skillsCreated = countAt(createIndex);
      plan.report.summary.skillsUpdated = updateIndices.reduce((sum, index) => sum + countAt(index), 0);
    }
    return plan.report;
  }

  /**
   * 只读白名单扫描源目录：
   * - `skills/**` → 全局技能；`workspace[-<slug>]/skills/**` 与 `agents/<slug>/agent/workshop-skills/**` → 对应助手；
   * - 只读取 `SKILL.md` 正文与技能目录内文件的相对路径清单（不读附件内容）；
   * - 跳过符号链接、隐藏项与未知助手目录，根目录其他内容不读取也不报告。
   */
  private async scanSourceDir(root: string, agentBySlug: Map<string, AgentRef>): Promise<ScanResult> {
    const files: SkillSourceFile[] = [];
    const preItems: SkillImportReportItem[] = [];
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
      if (entry.isSymbolicLink() || name.startsWith('.')) continue;
      if (name === 'skills') {
        if (!entry.isDirectory()) continue;
        await this.scanSkillsRoot(root, 'skills', null, undefined, files, ignore, error);
        continue;
      }
      if (name === 'workspace' || /^workspace-[a-z0-9][a-z0-9-]*$/.test(name)) {
        if (!entry.isDirectory()) continue;
        const skillsRel = `${name}/skills`;
        const st = await fs.lstat(this.abs(root, skillsRel)).catch(() => null);
        if (!st) continue;
        if (st.isSymbolicLink()) {
          ignore(skillsRel, 'SYMLINK_SKIPPED');
          continue;
        }
        if (!st.isDirectory()) continue;
        const slug = name === 'workspace' ? 'main' : name.slice('workspace-'.length);
        const agent = agentBySlug.get(slug);
        if (!agent) {
          ignore(name, 'UNKNOWN_AGENT', '目录对应的助手不在当前空间，未读取');
          continue;
        }
        await this.scanSkillsRoot(root, skillsRel, agent.id, slug, files, ignore, error);
        continue;
      }
      if (name === 'agents') {
        if (!entry.isDirectory()) continue;
        await this.scanAgentsRoot(root, agentBySlug, files, ignore, error);
        continue;
      }
    }
    return { files, preItems };
  }

  private async scanAgentsRoot(
    root: string,
    agentBySlug: Map<string, AgentRef>,
    files: SkillSourceFile[],
    ignore: IgnoreFn,
    error: IgnoreFn,
  ): Promise<void> {
    const agentEntries = await this.readDir(path.join(root, 'agents'));
    if (!agentEntries) {
      error('agents', 'READ_DIR_FAILED');
      return;
    }
    for (const agentEntry of agentEntries) {
      const baseRel = `agents/${agentEntry.name}`;
      if (agentEntry.isSymbolicLink()) {
        ignore(baseRel, 'SYMLINK_SKIPPED');
        continue;
      }
      if (agentEntry.name.startsWith('.')) {
        ignore(baseRel, 'HIDDEN_SKIPPED');
        continue;
      }
      if (!agentEntry.isDirectory()) {
        ignore(baseRel, 'OUT_OF_SCOPE');
        continue;
      }
      const workshopRel = `${baseRel}/agent/workshop-skills`;
      const st = await fs.lstat(this.abs(root, workshopRel)).catch(() => null);
      if (!st) continue;
      if (st.isSymbolicLink()) {
        ignore(workshopRel, 'SYMLINK_SKIPPED');
        continue;
      }
      if (!st.isDirectory()) continue;
      const agent = agentBySlug.get(agentEntry.name);
      if (!agent) {
        ignore(baseRel, 'UNKNOWN_AGENT', '目录对应的助手不在当前空间，未读取');
        continue;
      }
      await this.scanSkillsRoot(root, workshopRel, agent.id, agentEntry.name, files, ignore, error);
    }
  }

  /** 扫描一个技能根目录（`skills/`、`workspace-<slug>/skills/`、`agents/<slug>/agent/workshop-skills/`）下的顶层技能目录。 */
  private async scanSkillsRoot(
    root: string,
    relRoot: string,
    agentId: string | null,
    agentSlug: string | undefined,
    files: SkillSourceFile[],
    ignore: IgnoreFn,
    error: IgnoreFn,
  ): Promise<void> {
    const entries = await this.readDir(this.abs(root, relRoot));
    if (!entries) {
      error(relRoot, 'READ_DIR_FAILED');
      return;
    }
    for (const entry of entries) {
      const relPath = `${relRoot}/${entry.name}`;
      if (entry.isSymbolicLink()) {
        ignore(relPath, 'SYMLINK_SKIPPED');
        continue;
      }
      if (entry.name.startsWith('.')) {
        ignore(relPath, 'HIDDEN_SKIPPED');
        continue;
      }
      if (entry.isDirectory()) {
        await this.scanSkillDir(root, relPath, entry.name, agentId, agentSlug, files, ignore, error);
        continue;
      }
      ignore(relPath, 'OUT_OF_SCOPE', '技能根目录下的散落文件不导入');
    }
  }

  /**
   * 扫描单个技能根目录：递归收集文件相对路径与 `SKILL.md`（支持 `qingsheng-skill/skill/SKILL.md` 这类嵌套），
   * 除 `SKILL.md` 外的普通文件仅记录相对路径作为附件清单，不读取内容。
   */
  private async scanSkillDir(
    root: string,
    relDir: string,
    rootDirName: string,
    agentId: string | null,
    agentSlug: string | undefined,
    files: SkillSourceFile[],
    ignore: IgnoreFn,
    error: IgnoreFn,
  ): Promise<void> {
    const collected: string[] = [];
    const skillFiles: string[] = [];
    const walk = async (dirAbs: string, innerPrefix: string): Promise<void> => {
      const entries = await this.readDir(dirAbs);
      if (!entries) {
        error(innerPrefix ? `${relDir}/${innerPrefix}` : relDir, 'READ_DIR_FAILED');
        return;
      }
      for (const entry of entries) {
        const inner = innerPrefix ? `${innerPrefix}/${entry.name}` : entry.name;
        const fullRel = `${relDir}/${inner}`;
        if (entry.isSymbolicLink()) {
          ignore(fullRel, 'SYMLINK_SKIPPED');
          continue;
        }
        if (entry.name.startsWith('.')) {
          ignore(fullRel, 'HIDDEN_SKIPPED');
          continue;
        }
        if (entry.isDirectory()) {
          await walk(path.join(dirAbs, entry.name), inner);
          continue;
        }
        if (!entry.isFile()) {
          ignore(fullRel, 'OUT_OF_SCOPE');
          continue;
        }
        collected.push(inner);
        if (entry.name === 'SKILL.md') skillFiles.push(inner);
      }
    };
    await walk(this.abs(root, relDir), '');

    skillFiles.sort((a, b) => {
      const depthDiff = a.split('/').length - b.split('/').length;
      if (depthDiff !== 0) return depthDiff;
      return a < b ? -1 : a > b ? 1 : 0;
    });
    const chosen = skillFiles[0];
    if (!chosen) {
      ignore(relDir, 'NO_SKILL_MD', '技能目录缺少 SKILL.md');
      return;
    }

    const relPath = `${relDir}/${chosen}`;
    const absPath = this.abs(root, relPath);
    try {
      const stat = await fs.lstat(absPath);
      if (!stat.isFile()) {
        error(relPath, 'NOT_A_FILE');
        return;
      }
      if (stat.size > SKILL_IMPORT_FILE_MAX_BYTES) {
        ignore(relPath, 'FILE_TOO_LARGE', `超过 ${SKILL_IMPORT_FILE_MAX_BYTES} 字节`);
        return;
      }
      const content = await fs.readFile(absPath, 'utf8');
      const attachments = collected.filter((item) => item !== chosen).sort();
      files.push({
        relPath,
        content,
        agentId,
        agentSlug,
        rootDirName,
        attachments,
      });
    } catch {
      error(relPath, 'READ_FAILED');
    }
  }

  private abs(root: string, relPath: string): string {
    return path.join(root, ...relPath.split('/'));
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
}
