/**
 * 记忆输入校验（REQ-20261230-memory-context，D-051）：
 * 合法返回规范化后的值，非法返回 null，由调用方统一映射为 400 VALIDATION_ERROR。
 */

export const MEMORY_TAGS = ['健康', '财务', '工作', '人脉', '生活', '笔记', '资料', '归档'] as const;
export const MEMORY_ENTRY_KINDS = ['fact', 'preference', 'lesson', 'decision'] as const;
export const MEMORY_ENTRY_STATUSES = ['active', 'archived', 'superseded'] as const;
export const MEMORY_PRIVACY_TIERS = ['private', 'shared'] as const;
export const MEMORY_DOCUMENT_KINDS = ['memory', 'shared'] as const;
export const KNOWLEDGE_PAGE_TYPES = ['source', 'entity', 'concept', 'synthesis', 'report'] as const;
export const KNOWLEDGE_PAGE_STATUSES = ['active', 'draft', 'archived'] as const;

export type MemoryTag = (typeof MEMORY_TAGS)[number];
export type MemoryEntryKindValue = (typeof MEMORY_ENTRY_KINDS)[number];
export type MemoryEntryStatusValue = (typeof MEMORY_ENTRY_STATUSES)[number];
export type MemoryPrivacyTierValue = (typeof MEMORY_PRIVACY_TIERS)[number];
export type MemoryDocumentKindValue = (typeof MEMORY_DOCUMENT_KINDS)[number];
export type KnowledgePageTypeValue = (typeof KNOWLEDGE_PAGE_TYPES)[number];
export type KnowledgePageStatusValue = (typeof KNOWLEDGE_PAGE_STATUSES)[number];

export const MEMORY_ENTRY_CONTENT_MAX = 1000;
export const MEMORY_DOCUMENT_TITLE_MAX = 120;
export const MEMORY_DOCUMENT_CONTENT_MAX = 20000;
export const DAILY_NOTE_CONTENT_MAX = 2000;
export const MEMORY_SOURCE_KEY_MAX = 200;
export const MEMORY_QUERY_MAX = 100;
export const KNOWLEDGE_PAGE_TITLE_MAX = 200;
export const KNOWLEDGE_PAGE_BODY_MAX = 500000;
/** 工具写入知识页正文上限（D-062）：避免工具参数与确认预览过大。 */
export const KNOWLEDGE_PAGE_TOOL_BODY_MAX = 20000;
export const USER_PROFILE_CONTENT_MAX = 20000;
export const KNOWLEDGE_PAGE_TAG_MAX = 32;
export const KNOWLEDGE_PAGE_TAGS_MAX = 32;
export const KNOWLEDGE_PAGE_SOURCE_ID_MAX = 200;
export const KNOWLEDGE_PAGE_SOURCE_IDS_MAX = 100;

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
// 正文类内容保留换行、制表与回车，其余控制字符拒绝
const FORBIDDEN_TEXT_CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

function validateTrimmedText(value: unknown, maxLength: number, forbidControl: boolean): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length < 1 || trimmed.length > maxLength) return null;
  if (forbidControl ? CONTROL_CHARS.test(trimmed) : FORBIDDEN_TEXT_CONTROL.test(trimmed)) return null;
  return trimmed;
}

/** 记忆条目正文：去首尾空白后 1–1000 字符，允许换行，拒绝 NUL 等控制字符。 */
export function validateMemoryEntryContent(value: unknown): string | null {
  return validateTrimmedText(value, MEMORY_ENTRY_CONTENT_MAX, false);
}

/** 记忆文档标题：去首尾空白后 1–120 字符，无控制字符。 */
export function validateMemoryDocumentTitle(value: unknown): string | null {
  return validateTrimmedText(value, MEMORY_DOCUMENT_TITLE_MAX, true);
}

/** 记忆文档正文：去首尾空白后 1–20000 字符，允许换行，拒绝 NUL 等控制字符。 */
export function validateMemoryDocumentContent(value: unknown): string | null {
  return validateTrimmedText(value, MEMORY_DOCUMENT_CONTENT_MAX, false);
}

/** 每日日记追加段落：去首尾空白后 1–2000 字符，允许换行，拒绝 NUL 等控制字符。 */
export function validateDailyNoteContent(value: unknown): string | null {
  return validateTrimmedText(value, DAILY_NOTE_CONTENT_MAX, false);
}

/** 来源幂等键：去首尾空白后 1–200 字符，无控制字符。 */
export function validateSourceKey(value: unknown): string | null {
  return validateTrimmedText(value, MEMORY_SOURCE_KEY_MAX, true);
}

function validateEnum<T extends string>(value: unknown, allowed: readonly T[]): T | null {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : null;
}

export function validateMemoryEntryKind(value: unknown): MemoryEntryKindValue | null {
  return validateEnum(value, MEMORY_ENTRY_KINDS);
}

export function validateMemoryEntryStatus(value: unknown): MemoryEntryStatusValue | null {
  return validateEnum(value, MEMORY_ENTRY_STATUSES);
}

export function validateMemoryPrivacyTier(value: unknown): MemoryPrivacyTierValue | null {
  return validateEnum(value, MEMORY_PRIVACY_TIERS);
}

export function validateMemoryDocumentKind(value: unknown): MemoryDocumentKindValue | null {
  return validateEnum(value, MEMORY_DOCUMENT_KINDS);
}

/** 标签：必须是 8 类主题之一，去重后最多 8 个；非数组或含非法项返回 null。 */
export function validateMemoryTags(value: unknown): MemoryTag[] | null {
  if (!Array.isArray(value)) return null;
  const seen = new Set<MemoryTag>();
  for (const item of value) {
    if (typeof item !== 'string' || !(MEMORY_TAGS as readonly string[]).includes(item)) return null;
    seen.add(item as MemoryTag);
  }
  if (seen.size > MEMORY_TAGS.length) return null;
  return [...seen];
}

/** 置信度：0–1 的有限数字。 */
export function validateConfidence(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  if (value < 0 || value > 1) return null;
  return value;
}

/** 检索关键词：缺省或空串视为未提供；否则去首尾空白后 1–100 字符、无控制字符。 */
export function validateMemoryQuery(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') return null;
  if (value.trim() === '') return undefined;
  return validateTrimmedText(value, MEMORY_QUERY_MAX, true);
}

function validateStringList(value: unknown, itemMax: number, maxCount: number): string[] | null {
  if (!Array.isArray(value)) return null;
  const seen = new Set<string>();
  for (const item of value) {
    const normalized = validateTrimmedText(item, itemMax, true);
    if (!normalized) return null;
    seen.add(normalized);
    if (seen.size > maxCount) return null;
  }
  return [...seen];
}

export function validateKnowledgePageType(value: unknown): KnowledgePageTypeValue | null {
  return validateEnum(value, KNOWLEDGE_PAGE_TYPES);
}

export function validateKnowledgePageStatus(value: unknown): KnowledgePageStatusValue | null {
  return validateEnum(value, KNOWLEDGE_PAGE_STATUSES);
}

/** 知识页标题：去首尾空白后 1–200 字符，无控制字符。 */
export function validateKnowledgePageTitle(value: unknown): string | null {
  return validateTrimmedText(value, KNOWLEDGE_PAGE_TITLE_MAX, true);
}

/** 知识页正文：去首尾空白后 1–500000 字符，允许换行，拒绝 NUL 等控制字符。 */
export function validateKnowledgePageBody(value: unknown): string | null {
  return validateTrimmedText(value, KNOWLEDGE_PAGE_BODY_MAX, false);
}

/** 工具写入知识页正文（save_knowledge_page，D-062）：去首尾空白后 1–20000 字符，允许换行与制表。 */
export function validateKnowledgePageToolBody(value: unknown): string | null {
  return validateTrimmedText(value, KNOWLEDGE_PAGE_TOOL_BODY_MAX, false);
}

/**
 * 用户画像正文（D-062）：允许空串清空（去首尾空白后为空即返回空串），非空时 1–20000 字符，
 * 允许换行与制表，拒绝其他控制字符；非字符串返回 null。
 */
export function validateUserProfileContent(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return '';
  if (trimmed.length > USER_PROFILE_CONTENT_MAX) return null;
  if (FORBIDDEN_TEXT_CONTROL.test(trimmed)) return null;
  return trimmed;
}

/** 知识页标签：字符串数组，单项去空白后 1–32 字符、无控制字符，去重后最多 32 个。 */
export function validateKnowledgePageTags(value: unknown): string[] | null {
  return validateStringList(value, KNOWLEDGE_PAGE_TAG_MAX, KNOWLEDGE_PAGE_TAGS_MAX);
}

/** 知识页来源引用：字符串数组，单项去空白后 1–200 字符、无控制字符，去重后最多 100 个。 */
export function validateKnowledgePageSourceIds(value: unknown): string[] | null {
  return validateStringList(value, KNOWLEDGE_PAGE_SOURCE_ID_MAX, KNOWLEDGE_PAGE_SOURCE_IDS_MAX);
}

/** 日记日期：YYYY-MM-DD 且为真实存在的公历日期。 */
export function validateDailyNoteDate(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return value;
}

/** 按 Asia/Shanghai（UTC+8，无夏令时）返回 YYYY-MM-DD。 */
export function shanghaiDateString(at: Date = new Date()): string {
  const shifted = new Date(at.getTime() + 8 * 60 * 60 * 1000);
  const year = shifted.getUTCFullYear();
  const month = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const day = String(shifted.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/** 按 Asia/Shanghai（UTC+8，无夏令时）返回 HH:mm。 */
export function shanghaiTimeString(at: Date = new Date()): string {
  const shifted = new Date(at.getTime() + 8 * 60 * 60 * 1000);
  const hours = String(shifted.getUTCHours()).padStart(2, '0');
  const minutes = String(shifted.getUTCMinutes()).padStart(2, '0');
  return `${hours}:${minutes}`;
}
