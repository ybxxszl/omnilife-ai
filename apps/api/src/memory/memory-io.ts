/**
 * 记忆 Markdown 导入导出（REQ-20261230-memory-io，D-055）：
 * 纯函数，无文件系统与数据库依赖——frontmatter 子集解析、知识页解析、长文档分段与合并、
 * 导入计划与报告、导出文件重建。目录扫描与落库由 MemoryIoService 负责。
 */

import { MEMORY_DOCUMENT_TITLE_MAX, validateDailyNoteDate } from './memory-input';

/** 导入来源幂等键前缀：`import:openclaw:<相对源目录的路径>`，分段追加 `#part-<n>`（n ≥ 2）。 */
export const IMPORT_SOURCE_KEY_PREFIX = 'import:openclaw:';
/** 记忆文档单段上限：低于 `MEMORY_DOCUMENT_CONTENT_MAX`（20000），留出余量并保证每段可编辑。 */
export const MEMORY_DOCUMENT_CHUNK_CHARS = 18000;
/** 每日日记单篇导入上限（存储不限，仅防异常大文件；超出截断并告警）。 */
export const IMPORT_DAILY_NOTE_MAX_CHARS = 200000;
/** 知识库页面正文导入上限（超出截断并告警）。 */
export const IMPORT_KNOWLEDGE_BODY_MAX_CHARS = 500000;
export const IMPORT_KNOWLEDGE_PAGE_TYPE_MAX = 50;
export const IMPORT_KNOWLEDGE_TITLE_MAX = 200;
export const IMPORT_KNOWLEDGE_STATUS_MAX = 32;
export const IMPORT_KNOWLEDGE_TAG_MAX_CHARS = 32;
export const IMPORT_KNOWLEDGE_TAGS_MAX = 32;
export const IMPORT_KNOWLEDGE_SOURCE_ID_MAX_CHARS = 200;
export const IMPORT_KNOWLEDGE_SOURCE_IDS_MAX = 100;
/** 报告 items 上限，超出截断并置 itemsTruncated。 */
export const IMPORT_REPORT_ITEMS_MAX = 2000;

// ---------- 文本工具 ----------

export function normalizeNewlines(text: string): string {
  return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

export function collapseWhitespace(text: string): string {
  return text.trim().replace(/\s+/g, ' ');
}

/** 按 UTF-16 长度截断（与既有校验口径一致），不切断代理对；超长时以 `…` 结尾。 */
export function truncateChars(text: string, maxChars: number): string {
  if (maxChars <= 0) return '';
  if (text.length <= maxChars) return text;
  let end = maxChars - 1;
  if (end > 0 && /[\uD800-\uDBFF]/.test(text[end - 1])) end -= 1;
  return `${text.slice(0, end)}…`;
}

function basename(relPath: string): string {
  const index = relPath.lastIndexOf('/');
  return index >= 0 ? relPath.slice(index + 1) : relPath;
}

function basenameWithoutMd(relPath: string): string {
  const name = basename(relPath);
  return name.replace(/\.md$/i, '');
}

/** 从正文提取第一个一级标题（`# 标题`），去掉尾部闭合 #。 */
export function extractMarkdownHeading(text: string): string | null {
  for (const rawLine of normalizeNewlines(text).split('\n')) {
    const match = /^#\s+(.+)$/.exec(rawLine.trim());
    if (match) {
      const heading = match[1].replace(/\s+#+\s*$/, '').trim();
      if (heading) return heading;
    }
  }
  return null;
}

// ---------- frontmatter（YAML 子集） ----------

export type FrontmatterValue = string | string[];

export interface ParsedFrontmatter {
  data: Record<string, FrontmatterValue>;
  body: string;
}

function unquote(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length >= 2) {
    const first = trimmed[0];
    const last = trimmed[trimmed.length - 1];
    if (first === '"' && last === '"') {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (typeof parsed === 'string') return parsed;
      } catch {
        // 非合法 JSON 双引号串按普通去引号处理
      }
      return trimmed.slice(1, -1);
    }
    if (first === "'" && last === "'") return trimmed.slice(1, -1);
  }
  return trimmed;
}

function parseInlineArray(raw: string): string[] {
  const inner = raw.slice(1, -1).trim();
  if (!inner) return [];
  return inner
    .split(',')
    .map((item) => unquote(item))
    .filter((item) => item.length > 0);
}

/**
 * 解析 Markdown frontmatter（`---` 包裹）：支持 `key: value`、行内数组 `[a, b]`、
 * 多行列表 `key:\n  - item` 与引号值；嵌套对象/未知行忽略。无 frontmatter 或未闭合返回 null。
 */
export function parseFrontmatter(text: string): ParsedFrontmatter | null {
  const normalized = normalizeNewlines(text);
  if (!normalized.startsWith('---\n')) return null;
  const lines = normalized.split('\n');
  let closing = -1;
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i].trim() === '---') {
      closing = i;
      break;
    }
  }
  if (closing < 0) return null;

  const data: Record<string, FrontmatterValue> = {};
  let currentKey: string | null = null;
  for (let i = 1; i < closing; i += 1) {
    const line = lines[i];
    const keyMatch = /^([A-Za-z0-9_-]+):(.*)$/.exec(line);
    if (keyMatch) {
      const key = keyMatch[1];
      const rest = keyMatch[2].trim();
      currentKey = key;
      if (rest === '') data[key] = [];
      else if (rest.startsWith('[') && rest.endsWith(']')) data[key] = parseInlineArray(rest);
      else data[key] = unquote(rest);
      continue;
    }
    const listMatch = /^\s+-\s*(.*)$/.exec(line);
    if (listMatch && currentKey) {
      const existing = data[currentKey];
      const item = unquote(listMatch[1]);
      if (Array.isArray(existing)) {
        if (item.length > 0) existing.push(item);
      } else if (typeof existing === 'string' && existing === '' && item.length > 0) {
        data[currentKey] = [item];
      }
      continue;
    }
    // 缩进续行（YAML 折叠纯量）：如 `description:\n  Use this skill ...` 拼成一行
    const contMatch = /^\s+(\S.*)$/.exec(line);
    if (contMatch && currentKey && !contMatch[1].startsWith('#')) {
      const text = unquote(contMatch[1]);
      const existing = data[currentKey];
      if (Array.isArray(existing) && existing.length === 0) {
        data[currentKey] = text;
      } else if (typeof existing === 'string' && text.length > 0) {
        data[currentKey] = existing ? `${existing} ${text}` : text;
      }
    }
  }
  // 后面没有列表项的多行键按空串处理
  for (const [key, value] of Object.entries(data)) {
    if (Array.isArray(value) && value.length === 0) data[key] = '';
  }

  return { data, body: lines.slice(closing + 1).join('\n').trim() };
}

function frontmatterString(value: FrontmatterValue | undefined): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value[0] ?? '';
  return '';
}

function frontmatterArray(value: FrontmatterValue | undefined): string[] {
  if (Array.isArray(value)) return value;
  if (typeof value === 'string') return value.trim() ? [value] : [];
  return [];
}

// ---------- 知识库页面 ----------

export interface ParsedKnowledgePage {
  pageType: string;
  title: string;
  tags: string[];
  status: string;
  sourceIds: string[];
  body: string;
}

export type KnowledgeParseFailure = 'NO_FRONTMATTER' | 'MISSING_PAGE_TYPE' | 'EMPTY_BODY';

export type KnowledgeParseResult =
  | { ok: true; page: ParsedKnowledgePage }
  | { ok: false; reason: KnowledgeParseFailure };

function normalizeTags(value: FrontmatterValue | undefined): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of frontmatterArray(value)) {
    const tag = collapseWhitespace(item);
    if (!tag || tag.length > IMPORT_KNOWLEDGE_TAG_MAX_CHARS || seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
    if (out.length >= IMPORT_KNOWLEDGE_TAGS_MAX) break;
  }
  return out;
}

function normalizeSourceIds(value: FrontmatterValue | undefined): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of frontmatterArray(value)) {
    const sourceId = collapseWhitespace(item);
    if (!sourceId || sourceId.length > IMPORT_KNOWLEDGE_SOURCE_ID_MAX_CHARS || seen.has(sourceId)) continue;
    seen.add(sourceId);
    out.push(sourceId);
    if (out.length >= IMPORT_KNOWLEDGE_SOURCE_IDS_MAX) break;
  }
  return out;
}

/**
 * 解析知识库页面：必须有 frontmatter 且含 `pageType`，正文非空；
 * 标题取 frontmatter.title → 正文一级标题 → 文件名；tags/status/sourceIds 做清洗与上限。
 */
export function parseKnowledgePage(relPath: string, content: string): KnowledgeParseResult {
  const parsed = parseFrontmatter(content);
  if (!parsed) return { ok: false, reason: 'NO_FRONTMATTER' };
  const pageTypeRaw = collapseWhitespace(frontmatterString(parsed.data.pageType));
  if (!pageTypeRaw) return { ok: false, reason: 'MISSING_PAGE_TYPE' };
  const body = parsed.body.trim();
  if (!body) return { ok: false, reason: 'EMPTY_BODY' };

  const titleRaw =
    collapseWhitespace(frontmatterString(parsed.data.title)) ||
    collapseWhitespace(extractMarkdownHeading(body) ?? '') ||
    basenameWithoutMd(relPath);
  const statusRaw = collapseWhitespace(frontmatterString(parsed.data.status));
  return {
    ok: true,
    page: {
      pageType: truncateChars(pageTypeRaw, IMPORT_KNOWLEDGE_PAGE_TYPE_MAX),
      title: truncateChars(titleRaw, IMPORT_KNOWLEDGE_TITLE_MAX),
      tags: normalizeTags(parsed.data.tags),
      status: statusRaw ? truncateChars(statusRaw, IMPORT_KNOWLEDGE_STATUS_MAX) : 'active',
      sourceIds: normalizeSourceIds(parsed.data.sourceIds),
      body,
    },
  };
}

// ---------- 记忆文档分段与来源键 ----------

export function buildImportSourceKey(relPath: string, partIndex: number): string {
  const base = `${IMPORT_SOURCE_KEY_PREFIX}${relPath}`;
  return partIndex <= 1 ? base : `${base}#part-${partIndex}`;
}

export function parseImportSourceKey(sourceKey: string): { relPath: string; part: number } | null {
  if (!sourceKey.startsWith(IMPORT_SOURCE_KEY_PREFIX)) return null;
  const rest = sourceKey.slice(IMPORT_SOURCE_KEY_PREFIX.length);
  if (!rest) return null;
  if (!rest.includes('#part-')) return { relPath: rest, part: 1 };
  const match = /^(.*)#part-(\d+)$/.exec(rest);
  if (!match) return null;
  const part = Number(match[2]);
  if (!Number.isSafeInteger(part) || part < 2) return null;
  return { relPath: match[1], part };
}

/**
 * 按行边界把 Markdown 分段，每段不超过 maxChars；超长单行硬切。
 * 分段后 `mergeChunks(chunks)` 可还原规范化后的原文（超长单行硬切处会多出换行）。
 */
export function chunkMarkdown(content: string, maxChars = MEMORY_DOCUMENT_CHUNK_CHARS): string[] {
  const normalized = normalizeNewlines(content).trim();
  if (!normalized) return [];
  const limit = Math.max(1, Math.floor(maxChars));
  if (normalized.length <= limit) return [normalized];

  const lines = normalized.split('\n');
  const chunks: string[] = [];
  let current: string[] = [];
  let currentLength = 0;
  const flush = (): void => {
    if (current.length === 0) return;
    const text = current.join('\n');
    if (text.trim().length > 0) chunks.push(text);
    current = [];
    currentLength = 0;
  };

  for (const line of lines) {
    if (line.length > limit) {
      flush();
      let rest = line;
      while (rest.length > limit) {
        let cut = limit;
        if (/[\uD800-\uDBFF]/.test(rest[cut - 1])) cut -= 1;
        if (cut <= 0) cut = 1;
        chunks.push(rest.slice(0, cut));
        rest = rest.slice(cut);
      }
      if (rest.length > 0) {
        current = [rest];
        currentLength = rest.length;
      }
      continue;
    }
    if (current.length === 0) {
      current = [line];
      currentLength = line.length;
      continue;
    }
    if (currentLength + 1 + line.length <= limit) {
      current.push(line);
      currentLength += 1 + line.length;
    } else {
      flush();
      current = [line];
      currentLength = line.length;
    }
  }
  flush();
  return chunks;
}

export function mergeChunks(chunks: string[]): string {
  return chunks.join('\n');
}

export function deriveDocumentTitle(content: string, fallback: string): string {
  const heading = extractMarkdownHeading(content);
  const base = collapseWhitespace(heading ?? fallback) || collapseWhitespace(fallback);
  return truncateChars(base, MEMORY_DOCUMENT_TITLE_MAX);
}

export function buildPartTitle(baseTitle: string, index: number, total: number): string {
  if (total <= 1) return truncateChars(baseTitle, MEMORY_DOCUMENT_TITLE_MAX);
  const suffix = `（${index}/${total}）`;
  return `${truncateChars(baseTitle, MEMORY_DOCUMENT_TITLE_MAX - suffix.length)}${suffix}`;
}

// ---------- 导入计划与报告 ----------

export type ImportSourceKind = 'memory' | 'daily' | 'user' | 'shared' | 'knowledge';

export interface ImportSourceFile {
  kind: ImportSourceKind;
  /** 相对源目录的 POSIX 路径，如 `workspace/MEMORY.md`、`wiki/shared/concepts/foo.md`。 */
  relPath: string;
  content: string;
  agentSlug?: string;
  agentId?: string;
  agentName?: string;
  /** 仅 daily 使用：文件名解析出的 YYYY-MM-DD。 */
  date?: string;
}

export interface ImportExistingState {
  documentSourceKeys: Set<string>;
  knowledgeSourceKeys: Set<string>;
  /** 已有记忆文档 sourceKey → id（D-062 覆盖更新按 id 更新/删除；缺省时已存在分段按跳过处理）。 */
  documentIdBySourceKey?: Record<string, string>;
  /** 已有知识页 sourceKey → id（D-062 覆盖更新按 id 更新；缺省时已存在知识页按跳过处理）。 */
  knowledgeIdBySourceKey?: Record<string, string>;
  /** `${agentId}|${date}` */
  dailyKeys: Set<string>;
  userProfileContent: string | null;
}

export interface ImportReportItem {
  type: 'memory_document' | 'daily_note' | 'knowledge_page' | 'user_profile' | 'ignored' | 'error';
  action: 'create' | 'update' | 'delete' | 'unchanged' | 'skip' | 'ignore' | 'error';
  source: string;
  target?: string;
  reason?: string;
  detail?: string;
}

export interface ImportWarning {
  source: string;
  code: 'TRUNCATED';
  detail: string;
}

export interface ImportSummary {
  sourceFiles: number;
  documentsCreated: number;
  documentsUpdated: number;
  documentsDeleted: number;
  documentsSkipped: number;
  dailyNotesCreated: number;
  dailyNotesSkipped: number;
  knowledgePagesCreated: number;
  knowledgePagesUpdated: number;
  knowledgePagesSkipped: number;
  userProfile: 'update' | 'unchanged' | 'missing';
  ignored: number;
  errors: number;
}

export interface ImportReport {
  dryRun: boolean;
  sourceDir: string;
  summary: ImportSummary;
  warnings: ImportWarning[];
  items: ImportReportItem[];
  itemsTruncated: boolean;
}

export interface PlannedDocument {
  agentId: string | null;
  kind: 'memory' | 'shared';
  title: string;
  content: string;
  sourceKey: string;
}

export interface PlannedDocumentUpdate {
  id: string;
  title: string;
  content: string;
}

export interface PlannedDailyNote {
  agentId: string;
  date: string;
  content: string;
}

export interface PlannedKnowledgePage {
  pageType: string;
  title: string;
  tags: string[];
  status: string;
  body: string;
  sourceIds: string[];
  sourceKey: string;
}

export interface PlannedKnowledgePageUpdate {
  id: string;
  pageType: string;
  title: string;
  tags: string[];
  status: string;
  body: string;
  sourceIds: string[];
}

export interface ImportPlan {
  documents: PlannedDocument[];
  /** 覆盖更新（overwrite=true）时需更新的已有记忆文档分段。 */
  documentsToUpdate: PlannedDocumentUpdate[];
  /** 覆盖更新时源文件变短需删除的多余旧分段 id。 */
  documentsToDelete: string[];
  dailyNotes: PlannedDailyNote[];
  knowledgePages: PlannedKnowledgePage[];
  /** 覆盖更新时需更新的已有知识页。 */
  knowledgePagesToUpdate: PlannedKnowledgePageUpdate[];
  /** 仅在需要覆盖/创建用户画像时非空。 */
  userProfile: { content: string } | null;
  report: ImportReport;
}

export interface BuildImportPlanInput {
  files: ImportSourceFile[];
  /** 扫描阶段已判定的忽略/错误项（未知助手、策略排除、符号链接、读取失败等）。 */
  preItems: ImportReportItem[];
  existing: ImportExistingState;
}

function byRelPath(a: ImportSourceFile, b: ImportSourceFile): number {
  return a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0;
}

/**
 * 根据扫描到的源文件与库内已有状态生成导入计划与报告（纯函数，不落库）。
 * 幂等：默认（overwrite=false）记忆文档同一源文件任一分段已存在则整文件跳过；知识页/日记按唯一键跳过；用户画像相同则 unchanged。
 * 覆盖更新（overwrite=true，D-062）：记忆文档按分段覆盖更新已有分段、创建新增分段、删除多余旧分段；
 * 知识页按 sourceKey 覆盖更新；每日日记仍只增不改（已存在跳过）；用户画像已有覆盖逻辑不变。
 */
export function buildImportPlan(
  input: BuildImportPlanInput,
  options: { dryRun: boolean; overwrite?: boolean },
): ImportPlan {
  const overwrite = options.overwrite === true;
  const items: ImportReportItem[] = [...input.preItems];
  const warnings: ImportWarning[] = [];
  const documents: PlannedDocument[] = [];
  const documentsToUpdate: PlannedDocumentUpdate[] = [];
  const documentsToDelete: string[] = [];
  const dailyNotes: PlannedDailyNote[] = [];
  const knowledgePages: PlannedKnowledgePage[] = [];
  const knowledgePagesToUpdate: PlannedKnowledgePageUpdate[] = [];
  let userProfile: { content: string } | null = null;

  const summary: ImportSummary = {
    sourceFiles: input.files.length,
    documentsCreated: 0,
    documentsUpdated: 0,
    documentsDeleted: 0,
    documentsSkipped: 0,
    dailyNotesCreated: 0,
    dailyNotesSkipped: 0,
    knowledgePagesCreated: 0,
    knowledgePagesUpdated: 0,
    knowledgePagesSkipped: 0,
    userProfile: 'missing',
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

  // 记忆文档：私有 MEMORY.md 与共享 shared/*.md
  const documentFiles = input.files
    .filter((file) => file.kind === 'memory' || file.kind === 'shared')
    .sort(byRelPath);
  for (const file of documentFiles) {
    if (file.kind === 'memory' && !file.agentId) {
      ignore(file.relPath, 'MISSING_AGENT');
      continue;
    }
    const normalized = normalizeNewlines(file.content).trim();
    if (!normalized) {
      ignore(file.relPath, 'EMPTY_FILE');
      continue;
    }
    const parts = chunkMarkdown(normalized);
    const partKeys = parts.map((_, index) => buildImportSourceKey(file.relPath, index + 1));
    const baseKey = partKeys[0];
    const existingPartKeys = [...input.existing.documentSourceKeys]
      .filter((key) => key === baseKey || key.startsWith(`${baseKey}#part-`))
      .sort();
    const exists = existingPartKeys.length > 0;
    // 默认（overwrite=false）：同一源文件任一分段已存在即整文件跳过（含源文件变短后残留旧分段的情况）
    if (exists && !overwrite) {
      parts.forEach((_, index) => {
        items.push({
          type: 'memory_document',
          action: 'skip',
          source: file.relPath,
          target: `MemoryDocument:${partKeys[index]}`,
          reason: 'EXISTING',
          detail: `第 ${index + 1}/${parts.length} 段已存在，整文件跳过`,
        });
        summary.documentsSkipped += 1;
      });
      continue;
    }
    const fallback =
      file.kind === 'memory'
        ? `长期记忆（${file.agentName ?? file.agentSlug ?? '助手'}）`
        : basenameWithoutMd(file.relPath);
    const baseTitle = deriveDocumentTitle(normalized, fallback);
    if (exists && overwrite) {
      const idFor = (key: string): string | undefined => input.existing.documentIdBySourceKey?.[key];
      const plannedKeys = new Set(partKeys);
      parts.forEach((part, index) => {
        const sourceKey = partKeys[index];
        const title = buildPartTitle(baseTitle, index + 1, parts.length);
        const partDetail = parts.length > 1 ? `第 ${index + 1}/${parts.length} 段` : null;
        if (existingPartKeys.includes(sourceKey)) {
          const id = idFor(sourceKey);
          if (id) {
            documentsToUpdate.push({ id, title, content: part });
            items.push({
              type: 'memory_document',
              action: 'update',
              source: file.relPath,
              target: `MemoryDocument:${sourceKey}`,
              detail: `${partDetail ? `${partDetail}，` : ''}覆盖更新，${part.length} 字符`,
            });
            summary.documentsUpdated += 1;
          } else {
            items.push({
              type: 'memory_document',
              action: 'skip',
              source: file.relPath,
              target: `MemoryDocument:${sourceKey}`,
              reason: 'EXISTING',
              detail: '缺少已有记录标识，跳过覆盖',
            });
            summary.documentsSkipped += 1;
          }
          return;
        }
        documents.push({
          agentId: file.kind === 'shared' ? null : (file.agentId as string),
          kind: file.kind === 'shared' ? 'shared' : 'memory',
          title,
          content: part,
          sourceKey,
        });
        items.push({
          type: 'memory_document',
          action: 'create',
          source: file.relPath,
          target: `MemoryDocument:${sourceKey}`,
          detail: partDetail ? `${partDetail}，${part.length} 字符` : `${part.length} 字符`,
        });
        summary.documentsCreated += 1;
      });
      for (const key of existingPartKeys) {
        if (plannedKeys.has(key)) continue;
        const id = idFor(key);
        if (!id) continue;
        documentsToDelete.push(id);
        items.push({
          type: 'memory_document',
          action: 'delete',
          source: file.relPath,
          target: `MemoryDocument:${key}`,
          reason: 'EXTRA_PART',
          detail: '源文件变短，删除多余旧分段',
        });
        summary.documentsDeleted += 1;
      }
      continue;
    }
    parts.forEach((part, index) => {
      const sourceKey = partKeys[index];
      documents.push({
        agentId: file.kind === 'shared' ? null : (file.agentId as string),
        kind: file.kind === 'shared' ? 'shared' : 'memory',
        title: buildPartTitle(baseTitle, index + 1, parts.length),
        content: part,
        sourceKey,
      });
      items.push({
        type: 'memory_document',
        action: 'create',
        source: file.relPath,
        target: `MemoryDocument:${sourceKey}`,
        detail: parts.length > 1 ? `第 ${index + 1}/${parts.length} 段，${part.length} 字符` : `${part.length} 字符`,
      });
      summary.documentsCreated += 1;
    });
  }

  // 每日日记：按助手 + 日期唯一，只增不改
  const dailyFiles = input.files.filter((file) => file.kind === 'daily').sort(byRelPath);
  for (const file of dailyFiles) {
    if (!file.agentId) {
      ignore(file.relPath, 'MISSING_AGENT');
      continue;
    }
    if (!file.date || !validateDailyNoteDate(file.date)) {
      ignore(file.relPath, 'INVALID_DATE');
      continue;
    }
    let content = normalizeNewlines(file.content).trim();
    if (!content) {
      ignore(file.relPath, 'EMPTY_FILE');
      continue;
    }
    const target = `DailyNote:${file.agentSlug ?? file.agentId}/${file.date}`;
    if (input.existing.dailyKeys.has(`${file.agentId}|${file.date}`)) {
      items.push({
        type: 'daily_note',
        action: 'skip',
        source: file.relPath,
        target,
        reason: 'EXISTING',
        detail: '该助手当日日记已存在（只增不改）',
      });
      summary.dailyNotesSkipped += 1;
      continue;
    }
    if (content.length > IMPORT_DAILY_NOTE_MAX_CHARS) {
      content = truncateChars(content, IMPORT_DAILY_NOTE_MAX_CHARS);
      warnings.push({
        source: file.relPath,
        code: 'TRUNCATED',
        detail: `超过 ${IMPORT_DAILY_NOTE_MAX_CHARS} 字符，已截断`,
      });
    }
    dailyNotes.push({ agentId: file.agentId, date: file.date, content });
    items.push({ type: 'daily_note', action: 'create', source: file.relPath, target, detail: `${content.length} 字符` });
    summary.dailyNotesCreated += 1;
  }

  // 知识库页面：带 frontmatter pageType
  const knowledgeFiles = input.files.filter((file) => file.kind === 'knowledge').sort(byRelPath);
  for (const file of knowledgeFiles) {
    const sourceKey = buildImportSourceKey(file.relPath, 1);
    const result = parseKnowledgePage(file.relPath, file.content);
    if (!result.ok) {
      ignore(
        file.relPath,
        result.reason === 'NO_FRONTMATTER' ? 'NOT_KNOWLEDGE_PAGE' : result.reason,
        result.reason === 'NO_FRONTMATTER' ? '缺少 frontmatter，不是知识库页面' : undefined,
      );
      continue;
    }
    const target = `KnowledgePage:${sourceKey}`;
    const existingKey = input.existing.knowledgeSourceKeys.has(sourceKey);
    const existingId = existingKey ? input.existing.knowledgeIdBySourceKey?.[sourceKey] : undefined;
    if (existingKey && !(overwrite && existingId)) {
      items.push({ type: 'knowledge_page', action: 'skip', source: file.relPath, target, reason: 'EXISTING' });
      summary.knowledgePagesSkipped += 1;
      continue;
    }
    let body = result.page.body;
    if (body.length > IMPORT_KNOWLEDGE_BODY_MAX_CHARS) {
      body = truncateChars(body, IMPORT_KNOWLEDGE_BODY_MAX_CHARS);
      warnings.push({
        source: file.relPath,
        code: 'TRUNCATED',
        detail: `正文超过 ${IMPORT_KNOWLEDGE_BODY_MAX_CHARS} 字符，已截断`,
      });
    }
    if (existingId) {
      knowledgePagesToUpdate.push({
        id: existingId,
        pageType: result.page.pageType,
        title: result.page.title,
        tags: result.page.tags,
        status: result.page.status,
        body,
        sourceIds: result.page.sourceIds,
      });
      items.push({
        type: 'knowledge_page',
        action: 'update',
        source: file.relPath,
        target,
        detail: `${result.page.pageType} · ${result.page.title}`,
      });
      summary.knowledgePagesUpdated += 1;
      continue;
    }
    knowledgePages.push({ ...result.page, body, sourceKey });
    items.push({
      type: 'knowledge_page',
      action: 'create',
      source: file.relPath,
      target,
      detail: `${result.page.pageType} · ${result.page.title}`,
    });
    summary.knowledgePagesCreated += 1;
  }

  // 用户画像：仅 main 的 USER.md（其他目录的 USER.md 在扫描阶段已忽略）
  const userFiles = input.files.filter((file) => file.kind === 'user').sort(byRelPath);
  if (userFiles.length > 0) {
    const file = userFiles[0];
    for (const extra of userFiles.slice(1)) ignore(extra.relPath, 'USER_PROFILE_DUPLICATE');
    const content = normalizeNewlines(file.content).trim();
    if (!content) {
      ignore(file.relPath, 'EMPTY_FILE');
    } else if (input.existing.userProfileContent === content) {
      items.push({ type: 'user_profile', action: 'unchanged', source: file.relPath, target: 'UserProfile' });
      summary.userProfile = 'unchanged';
    } else {
      userProfile = { content };
      items.push({
        type: 'user_profile',
        action: 'update',
        source: file.relPath,
        target: 'UserProfile',
        detail: input.existing.userProfileContent === null ? '首次导入' : '覆盖当前用户画像',
      });
      summary.userProfile = 'update';
    }
  }

  const report: ImportReport = {
    dryRun: options.dryRun,
    sourceDir: '',
    summary,
    warnings,
    items: items.slice(0, IMPORT_REPORT_ITEMS_MAX),
    itemsTruncated: items.length > IMPORT_REPORT_ITEMS_MAX,
  };

  return {
    documents,
    documentsToUpdate,
    documentsToDelete,
    dailyNotes,
    knowledgePages,
    knowledgePagesToUpdate,
    userProfile,
    report,
  };
}

// ---------- 导出（DB → Markdown） ----------

export interface ExportDocumentRow {
  id: string;
  agentId: string | null;
  kind: 'memory' | 'shared';
  title: string;
  content: string;
  sourceKey: string | null;
}

export interface ExportDailyNoteRow {
  agentId: string;
  date: string;
  content: string;
}

export interface ExportKnowledgePageRow {
  id: string;
  pageType: string;
  title: string;
  tags: string[];
  status: string;
  body: string;
  sourceIds: string[];
  sourceKey: string | null;
  updatedAt: Date;
}

export interface ExportAgentRow {
  id: string;
  slug: string;
  name: string;
  rules: string;
}

export interface BuildExportInput {
  agents: ExportAgentRow[];
  documents: ExportDocumentRow[];
  dailyNotes: ExportDailyNoteRow[];
  knowledgePages: ExportKnowledgePageRow[];
  userProfile: { content: string } | null;
}

export interface ExportFile {
  path: string;
  content: string;
  bytes: number;
}

export interface ExportPayload {
  generatedAt: string;
  summary: {
    agents: number;
    documents: number;
    dailyNotes: number;
    knowledgePages: number;
    files: number;
  };
  files: ExportFile[];
}

const PAGE_TYPE_DIRS: Record<string, string> = {
  concept: 'concepts',
  entity: 'entities',
  source: 'sources',
  synthesis: 'syntheses',
  report: 'reports',
};

export function workspaceDirForSlug(slug: string): string {
  return slug === 'main' ? 'workspace' : `workspace-${slug}`;
}

function withTrailingNewline(text: string): string {
  return text.endsWith('\n') ? text : `${text}\n`;
}

function safeFilenameBase(title: string, fallback: string): string {
  const cleaned = collapseWhitespace(title)
    .replace(/[\\/:*?"<>|#\n\r\t]/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .trim();
  return cleaned || fallback;
}

function yamlScalar(value: string): string {
  return /^[A-Za-z0-9._-]+$/.test(value) ? value : JSON.stringify(value);
}

function buildKnowledgeFileContent(page: ExportKnowledgePageRow, pageId: string): string {
  const lines: string[] = [
    '---',
    `pageType: ${yamlScalar(page.pageType)}`,
    `id: ${yamlScalar(pageId)}`,
    `title: ${JSON.stringify(page.title)}`,
    `tags: [${page.tags.map((tag) => JSON.stringify(tag)).join(', ')}]`,
    `status: ${yamlScalar(page.status)}`,
  ];
  if (page.sourceIds.length === 0) lines.push('sourceIds: []');
  else {
    lines.push('sourceIds:');
    for (const sourceId of page.sourceIds) lines.push(`  - ${yamlScalar(sourceId)}`);
  }
  lines.push(`updatedAt: "${page.updatedAt.toISOString()}"`);
  lines.push('---', '', page.body.trim());
  return withTrailingNewline(lines.join('\n'));
}

function dailyNoteFileContent(date: string, content: string): string {
  const normalized = normalizeNewlines(content).trim();
  if (!normalized) return `# ${date}\n`;
  const firstLine = normalized.split('\n')[0].trim();
  if (firstLine.startsWith(`# ${date}`)) return withTrailingNewline(normalized);
  return withTrailingNewline(`# ${date}\n\n${normalized}`);
}

/**
 * 由库内数据重建与 openclaw 兼容的 Markdown 文件列表（不读写文件系统、不改变 DB）：
 * - 导入的分段记忆文档按 `sourceKey` 前缀分组、按段号合并还原为原文件路径；
 * - 非导入文档导出到 `notes/<标题>-<id8>.md`（私有）或 `shared/<标题>-<id8>.md`；
 * - 每日日记缺 `# 日期` 标题时补上，已有标题不重复；
 * - 知识库页面重建 frontmatter（pageType/id/title/tags/status/sourceIds/updatedAt）。
 */
export function buildExportPayload(input: BuildExportInput, generatedAt: Date = new Date()): ExportPayload {
  const agentBySlug = new Map(input.agents.map((agent) => [agent.slug, agent]));
  const agentById = new Map(input.agents.map((agent) => [agent.id, agent]));
  const usedPaths = new Set<string>();
  const files: ExportFile[] = [];

  const addFile = (filePath: string, content: string, idSuffix: string): void => {
    let finalPath = filePath;
    if (usedPaths.has(finalPath)) {
      const dot = filePath.lastIndexOf('.');
      const base = dot > filePath.lastIndexOf('/') ? filePath.slice(0, dot) : filePath;
      const ext = dot > filePath.lastIndexOf('/') ? filePath.slice(dot) : '';
      finalPath = `${base}-${idSuffix}${ext}`;
    }
    usedPaths.add(finalPath);
    files.push({ path: finalPath, content, bytes: Buffer.byteLength(content, 'utf8') });
  };

  // 记忆文档：按导入来源前缀分组（分段合并）
  interface DocumentGroup {
    key: string;
    kind: 'memory' | 'shared';
    agentId: string | null;
    relPath: string | null;
    rows: { part: number; row: ExportDocumentRow }[];
  }
  const groups = new Map<string, DocumentGroup>();
  for (const row of input.documents) {
    const parsed = row.sourceKey ? parseImportSourceKey(row.sourceKey) : null;
    const groupKey = parsed
      ? `import:${row.kind}:${row.agentId ?? ''}:${parsed.relPath}`
      : `doc:${row.id}`;
    let group = groups.get(groupKey);
    if (!group) {
      group = {
        key: groupKey,
        kind: row.kind,
        agentId: row.agentId,
        relPath: parsed?.relPath ?? null,
        rows: [],
      };
      groups.set(groupKey, group);
    }
    group.rows.push({ part: parsed?.part ?? 1, row });
  }

  const sortedGroups = [...groups.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  for (const group of sortedGroups) {
    group.rows.sort((a, b) => (a.part !== b.part ? a.part - b.part : a.row.id < b.row.id ? -1 : 1));
    const content = withTrailingNewline(mergeChunks(group.rows.map((item) => item.row.content)));
    const firstRow = group.rows[0].row;
    if (group.kind === 'shared') {
      const fileName = group.relPath
        ? basename(group.relPath)
        : `${safeFilenameBase(firstRow.title, 'shared-memory')}-${firstRow.id.slice(0, 8)}.md`;
      addFile(`shared/${fileName}`, content, firstRow.id.slice(0, 8));
    } else {
      const agent = group.agentId ? agentById.get(group.agentId) : undefined;
      const workspaceDir = agent ? workspaceDirForSlug(agent.slug) : 'workspace';
      if (group.relPath) {
        addFile(`${workspaceDir}/${basename(group.relPath)}`, content, firstRow.id.slice(0, 8));
      } else {
        const base = safeFilenameBase(firstRow.title, 'memory-note');
        addFile(`${workspaceDir}/notes/${base}-${firstRow.id.slice(0, 8)}.md`, content, firstRow.id.slice(0, 8));
      }
    }
  }

  // 用户画像：导出到 main 的 workspace/USER.md
  if (input.userProfile && input.userProfile.content.trim()) {
    const mainAgent = agentBySlug.get('main');
    const workspaceDir = mainAgent ? workspaceDirForSlug(mainAgent.slug) : 'workspace';
    addFile(`${workspaceDir}/USER.md`, withTrailingNewline(input.userProfile.content.trim()), 'user');
  }

  // 助手规则：AGENTS.md
  for (const agent of input.agents) {
    if (!agent.rules.trim()) continue;
    addFile(`${workspaceDirForSlug(agent.slug)}/AGENTS.md`, withTrailingNewline(agent.rules.trim()), agent.id.slice(0, 8));
  }

  // 每日日记
  const dailyNotes = [...input.dailyNotes].sort((a, b) => {
    if (a.agentId !== b.agentId) return a.agentId < b.agentId ? -1 : 1;
    return a.date < b.date ? -1 : a.date > b.date ? 1 : 0;
  });
  for (const note of dailyNotes) {
    const agent = agentById.get(note.agentId);
    const workspaceDir = agent ? workspaceDirForSlug(agent.slug) : 'workspace';
    addFile(
      `${workspaceDir}/memory/${note.date}.md`,
      dailyNoteFileContent(note.date, note.content),
      note.agentId.slice(0, 8),
    );
  }

  // 知识库页面
  const pages = [...input.knowledgePages].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const page of pages) {
    const parsed = page.sourceKey ? parseImportSourceKey(page.sourceKey) : null;
    const importedPath =
      parsed && parsed.relPath.startsWith('wiki/shared/') && parsed.relPath.toLowerCase().endsWith('.md')
        ? parsed.relPath
        : null;
    let filePath: string;
    let idBase: string;
    if (importedPath) {
      filePath = importedPath;
      idBase = basenameWithoutMd(importedPath);
    } else {
      const dir = PAGE_TYPE_DIRS[page.pageType] ?? safeFilenameBase(page.pageType, 'pages');
      const slug = safeFilenameBase(page.title, `page-${page.id.slice(0, 8)}`);
      filePath = `wiki/shared/${dir}/${slug}.md`;
      idBase = slug;
    }
    const pageId = `${page.pageType}.${idBase}`;
    addFile(filePath, buildKnowledgeFileContent(page, pageId), page.id.slice(0, 8));
  }

  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return {
    generatedAt: generatedAt.toISOString(),
    summary: {
      agents: input.agents.length,
      documents: input.documents.length,
      dailyNotes: input.dailyNotes.length,
      knowledgePages: input.knowledgePages.length,
      files: files.length,
    },
    files,
  };
}
