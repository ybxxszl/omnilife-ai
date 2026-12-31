/**
 * 技能导入（REQ-20261231-skills，D-057）：
 * 纯函数，无文件系统与数据库依赖——解析 `SKILL.md`（frontmatter 的 name/description 与正文）、
 * 整理附件相对路径清单、生成导入计划与报告。目录扫描与落库由 SkillsIoService 负责。
 */

import { IMPORT_REPORT_ITEMS_MAX, IMPORT_SOURCE_KEY_PREFIX, parseFrontmatter } from '../memory/memory-io';
import {
  SKILL_ATTACHMENTS_MAX,
  SKILL_ATTACHMENT_MAX,
  SKILL_CONTENT_MAX,
  SKILL_DESCRIPTION_MAX,
  SKILL_NAME_MAX,
  validateSkillContent,
  validateSkillDescription,
  validateSkillName,
  validateSkillSlug,
} from './skills-input';

/** 技能导入幂等键前缀：`import:openclaw:<SKILL.md 相对源目录的路径>`。 */
export const SKILL_IMPORT_SOURCE_KEY_PREFIX = IMPORT_SOURCE_KEY_PREFIX;
/** 单个 SKILL.md 读取上限（字节）：超过则跳过，不读取。 */
export const SKILL_IMPORT_FILE_MAX_BYTES = 2_000_000;

export interface SkillSourceFile {
  /** 相对源目录的 POSIX 路径，如 `workspace-lover/skills/qingsheng-skill/skill/SKILL.md`。 */
  relPath: string;
  content: string;
  /** 归属助手；null 表示全局技能。 */
  agentId: string | null;
  agentSlug?: string;
  /** 技能根目录名（相对技能根目录的首段，如 `qingsheng-skill`），作为 slug 兜底。 */
  rootDirName: string;
  /** 附件相对路径清单（相对技能根目录，已排除 SKILL.md、隐藏项与符号链接）。 */
  attachments: string[];
}

export interface SkillExistingState {
  sourceKeys: Set<string>;
  /** `${agentId ?? ''}|${slug}`：同空间同范围 slug 唯一。 */
  scopedSlugs: Set<string>;
  /** 已有技能 sourceKey → id（D-062 覆盖更新按 id 更新；缺省时已存在技能按跳过处理）。 */
  skillIdBySourceKey?: Record<string, string>;
}

export interface SkillImportReportItem {
  type: 'skill' | 'ignored' | 'error';
  action: 'create' | 'update' | 'skip' | 'ignore' | 'error';
  source: string;
  target?: string;
  reason?: string;
  detail?: string;
}

export interface SkillImportWarning {
  source: string;
  code: 'TRUNCATED';
  detail: string;
}

export interface SkillImportSummary {
  sourceFiles: number;
  skillsCreated: number;
  skillsUpdated: number;
  skillsSkipped: number;
  ignored: number;
  errors: number;
}

export interface SkillImportReport {
  dryRun: boolean;
  sourceDir: string;
  summary: SkillImportSummary;
  warnings: SkillImportWarning[];
  items: SkillImportReportItem[];
  itemsTruncated: boolean;
}

export interface PlannedSkill {
  agentId: string | null;
  slug: string;
  name: string;
  description: string;
  content: string;
  attachments: string[];
  sourceKey: string;
}

/** 覆盖更新计划（D-062）：仅更新内容字段，保留 slug、agentId 与 enabled。 */
export interface PlannedSkillUpdate {
  id: string;
  name: string;
  description: string;
  content: string;
  attachments: string[];
}

export interface SkillImportPlan {
  skills: PlannedSkill[];
  skillsToUpdate: PlannedSkillUpdate[];
  report: SkillImportReport;
}

export interface BuildSkillImportPlanInput {
  files: SkillSourceFile[];
  /** 扫描阶段已判定的忽略/错误项（符号链接、隐藏项、未知助手、读取失败等）。 */
  preItems: SkillImportReportItem[];
  existing: SkillExistingState;
}

export function buildSkillSourceKey(relPath: string): string {
  return `${SKILL_IMPORT_SOURCE_KEY_PREFIX}${relPath}`;
}

function frontmatterString(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.find((item): item is string => typeof item === 'string') ?? '';
  return '';
}

export type SkillParseFailure =
  | 'NO_FRONTMATTER'
  | 'MISSING_NAME'
  | 'MISSING_DESCRIPTION'
  | 'EMPTY_BODY'
  | 'INVALID_SLUG'
  | 'INVALID_NAME'
  | 'INVALID_DESCRIPTION'
  | 'INVALID_CONTENT';

export type SkillParseResult =
  | { ok: true; slug: string; name: string; description: string; content: string }
  | { ok: false; reason: SkillParseFailure; detail?: string };

/**
 * 解析 `SKILL.md`：必须有 frontmatter 且含 `name` 与 `description`，正文非空；
 * slug 优先取 frontmatter 的 `slug`（合法时），否则用技能根目录名；字段长度与字符按技能校验口径处理。
 */
export function parseSkillFile(text: string, fallbackSlug: string): SkillParseResult {
  const parsed = parseFrontmatter(text);
  if (!parsed) return { ok: false, reason: 'NO_FRONTMATTER' };

  const nameRaw = frontmatterString(parsed.data.name).trim().replace(/\s+/g, ' ');
  if (!nameRaw) return { ok: false, reason: 'MISSING_NAME' };
  const descriptionRaw = frontmatterString(parsed.data.description).trim().replace(/\s+/g, ' ');
  if (!descriptionRaw) return { ok: false, reason: 'MISSING_DESCRIPTION' };
  const body = parsed.body.trim();
  if (!body) return { ok: false, reason: 'EMPTY_BODY' };

  const name = validateSkillName(nameRaw);
  if (!name) return { ok: false, reason: 'INVALID_NAME', detail: `名称超过 ${SKILL_NAME_MAX} 字符或含控制字符` };
  const description = validateSkillDescription(descriptionRaw);
  if (!description) {
    return { ok: false, reason: 'INVALID_DESCRIPTION', detail: `描述超过 ${SKILL_DESCRIPTION_MAX} 字符或含控制字符` };
  }
  const content = validateSkillContent(body);
  if (!content) return { ok: false, reason: 'INVALID_CONTENT', detail: `正文超过 ${SKILL_CONTENT_MAX} 字符或含控制字符` };

  const frontmatterSlug = validateSkillSlug(frontmatterString(parsed.data.slug));
  const slug = frontmatterSlug ?? validateSkillSlug(fallbackSlug);
  if (!slug) return { ok: false, reason: 'INVALID_SLUG', detail: '技能目录名不是合法 slug' };

  return { ok: true, slug, name, description, content };
}

/**
 * 整理附件相对路径清单：去重、过滤非法路径（绝对路径、反斜杠、`..`、空段、控制字符、超长），
 * 超过上限时截断并告知调用方。
 */
export function normalizeSkillAttachments(raw: string[]): { attachments: string[]; truncated: boolean } {
  const seen = new Set<string>();
  const attachments: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const normalized = item.trim();
    if (normalized.length < 1 || normalized.length > SKILL_ATTACHMENT_MAX) continue;
    if (/[\u0000-\u001f\u007f]/.test(normalized)) continue;
    if (normalized.startsWith('/') || normalized.includes('\\')) continue;
    if (normalized.split('/').some((segment) => segment === '..' || segment === '')) continue;
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    if (attachments.length < SKILL_ATTACHMENTS_MAX) attachments.push(normalized);
  }
  return { attachments, truncated: seen.size > SKILL_ATTACHMENTS_MAX };
}

function byRelPath(a: SkillSourceFile, b: SkillSourceFile): number {
  return a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0;
}

/**
 * 根据扫描到的 `SKILL.md` 与库内已有状态生成导入计划与报告（纯函数，不落库）。
 * 默认（overwrite=false）：同一 `sourceKey` 已存在跳过不覆盖；同空间同范围 slug 冲突跳过并注明 `SLUG_CONFLICT`。
 * 覆盖更新（overwrite=true，D-062）：同 `sourceKey` 已存在则覆盖更新 name/description/content/attachments
 * （保留 slug、agentId 与 enabled），报告动作 `update`。
 */
export function buildSkillImportPlan(
  input: BuildSkillImportPlanInput,
  options: { dryRun: boolean; overwrite?: boolean },
): SkillImportPlan {
  const overwrite = options.overwrite === true;
  const items: SkillImportReportItem[] = [...input.preItems];
  const warnings: SkillImportWarning[] = [];
  const skills: PlannedSkill[] = [];
  const skillsToUpdate: PlannedSkillUpdate[] = [];
  const plannedSlugs = new Set<string>();

  const summary: SkillImportSummary = {
    sourceFiles: input.files.length,
    skillsCreated: 0,
    skillsUpdated: 0,
    skillsSkipped: 0,
    ignored: 0,
    errors: 0,
  };
  for (const item of input.preItems) {
    if (item.action === 'error') summary.errors += 1;
    else if (item.action === 'ignore') summary.ignored += 1;
  }

  const ignore = (source: string, reason: string, detail?: string): void => {
    items.push({ type: 'ignored', action: 'ignore', source, reason, detail });
    summary.ignored += 1;
  };

  const files = [...input.files].sort(byRelPath);
  for (const file of files) {
    const parsed = parseSkillFile(file.content, file.rootDirName);
    if (!parsed.ok) {
      ignore(file.relPath, parsed.reason, parsed.detail);
      continue;
    }
    const sourceKey = buildSkillSourceKey(file.relPath);
    const target = `Skill:${sourceKey}`;
    if (input.existing.sourceKeys.has(sourceKey)) {
      const existingId = overwrite ? input.existing.skillIdBySourceKey?.[sourceKey] : undefined;
      if (!existingId) {
        items.push({
          type: 'skill',
          action: 'skip',
          source: file.relPath,
          target,
          reason: 'EXISTING',
          detail: overwrite ? '缺少已有记录标识，跳过覆盖' : '已导入，跳过不覆盖',
        });
        summary.skillsSkipped += 1;
        continue;
      }
      const normalized = normalizeSkillAttachments(file.attachments);
      if (normalized.truncated) {
        warnings.push({
          source: file.relPath,
          code: 'TRUNCATED',
          detail: `附件超过 ${SKILL_ATTACHMENTS_MAX} 个，已截断`,
        });
      }
      skillsToUpdate.push({
        id: existingId,
        name: parsed.name,
        description: parsed.description,
        content: parsed.content,
        attachments: normalized.attachments,
      });
      items.push({
        type: 'skill',
        action: 'update',
        source: file.relPath,
        target,
        detail: `覆盖更新（保留原 slug 与启用状态）· ${parsed.name} · ${normalized.attachments.length} 个附件`,
      });
      summary.skillsUpdated += 1;
      continue;
    }
    const scopedKey = `${file.agentId ?? ''}|${parsed.slug}`;
    if (input.existing.scopedSlugs.has(scopedKey) || plannedSlugs.has(scopedKey)) {
      items.push({
        type: 'skill',
        action: 'skip',
        source: file.relPath,
        target,
        reason: 'SLUG_CONFLICT',
        detail: `同范围已存在 slug 为 ${parsed.slug} 的技能`,
      });
      summary.skillsSkipped += 1;
      continue;
    }
    const normalized = normalizeSkillAttachments(file.attachments);
    if (normalized.truncated) {
      warnings.push({
        source: file.relPath,
        code: 'TRUNCATED',
        detail: `附件超过 ${SKILL_ATTACHMENTS_MAX} 个，已截断`,
      });
    }
    plannedSlugs.add(scopedKey);
    skills.push({
      agentId: file.agentId,
      slug: parsed.slug,
      name: parsed.name,
      description: parsed.description,
      content: parsed.content,
      attachments: normalized.attachments,
      sourceKey,
    });
    items.push({
      type: 'skill',
      action: 'create',
      source: file.relPath,
      target,
      detail: `${parsed.slug} · ${parsed.name} · ${normalized.attachments.length} 个附件`,
    });
    summary.skillsCreated += 1;
  }

  const report: SkillImportReport = {
    dryRun: options.dryRun,
    sourceDir: '',
    summary,
    warnings,
    items: items.slice(0, IMPORT_REPORT_ITEMS_MAX),
    itemsTruncated: items.length > IMPORT_REPORT_ITEMS_MAX,
  };
  return { skills, skillsToUpdate, report };
}
