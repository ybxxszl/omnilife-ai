/**
 * 助手管理输入校验（REQ-20261231-manage-console，D-061）：
 * 纯函数，无数据库依赖；合法返回规范化后的值，非法返回 null，由调用方统一映射为 400 VALIDATION_ERROR。
 * 约束与 Agent平台设计一致：slug 空间内唯一且不可改、默认助手不可停用、停用不硬删；
 * isDefault 与 toolPolicy 不在此接口修改（策略走 /api/agents/:id/tool-policy）。
 */

export const AGENT_SLUG_MAX = 24;
export const AGENT_NAME_MAX = 24;
export const AGENT_EMOJI_MAX = 8;
export const AGENT_THEME_MAX = 200;
export const AGENT_PERSONA_MAX = 8000;
export const AGENT_SORT_ORDER_MAX = 1000;

const SLUG_PATTERN = /^[a-z][a-z0-9_-]*$/;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
// 人格正文保留换行、制表与回车，其余控制字符拒绝
const FORBIDDEN_TEXT_CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

export interface AgentCreateInput {
  slug: string;
  name: string;
  emoji: string;
  theme: string;
  identity: string;
  soul: string;
  rules: string;
  enabled: boolean;
  /** null 表示未指定，由服务按当前空间最大排序号 + 1 分配。 */
  sortOrder: number | null;
}

export interface AgentPatchInput {
  name?: string;
  emoji?: string;
  theme?: string;
  identity?: string;
  soul?: string;
  rules?: string;
  enabled?: boolean;
  sortOrder?: number;
}

const CREATE_FIELDS = new Set([
  'slug',
  'name',
  'emoji',
  'theme',
  'identity',
  'soul',
  'rules',
  'enabled',
  'sortOrder',
]);
const PATCH_FIELDS = new Set(['name', 'emoji', 'theme', 'identity', 'soul', 'rules', 'enabled', 'sortOrder']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 助手 slug：去首尾空白后 1–24 字符，小写字母开头，仅小写字母、数字、下划线与连字符。 */
export function validateAgentSlug(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length < 1 || trimmed.length > AGENT_SLUG_MAX) return null;
  if (!SLUG_PATTERN.test(trimmed)) return null;
  return trimmed;
}

/** 助手名称：去首尾空白后 1–24 字符，无控制字符。 */
export function validateAgentName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length < 1 || trimmed.length > AGENT_NAME_MAX) return null;
  if (CONTROL_CHARS.test(trimmed)) return null;
  return trimmed;
}

/** 助手 emoji：去首尾空白后 1–8 个 Unicode 码点，无控制字符（允许组合 emoji）。 */
export function validateAgentEmoji(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (CONTROL_CHARS.test(trimmed)) return null;
  if (Array.from(trimmed).length > AGENT_EMOJI_MAX) return null;
  return trimmed;
}

/** 助手主题：去首尾空白后 1–200 字符，无控制字符。 */
export function validateAgentTheme(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length < 1 || trimmed.length > AGENT_THEME_MAX) return null;
  if (CONTROL_CHARS.test(trimmed)) return null;
  return trimmed;
}

/** 人格正文（identity / soul / rules）：可为空串，去首尾空白后 ≤ 8000 字符，保留换行，拒绝其他控制字符。 */
export function validateAgentPersona(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length > AGENT_PERSONA_MAX) return null;
  if (FORBIDDEN_TEXT_CONTROL.test(trimmed)) return null;
  return trimmed;
}

/** 启用状态：必须是布尔值。 */
export function validateAgentEnabled(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null;
}

/** 排序号：整数 0–1000。 */
export function validateAgentSortOrder(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isInteger(value)) return null;
  if (value < 0 || value > AGENT_SORT_ORDER_MAX) return null;
  return value;
}

/** 解析创建请求体：只接受白名单字段，slug / name / emoji / theme 必填，其余可选。 */
export function validateAgentCreate(body: unknown): AgentCreateInput | null {
  if (!isRecord(body)) return null;
  for (const key of Object.keys(body)) {
    if (!CREATE_FIELDS.has(key)) return null;
  }
  const slug = validateAgentSlug(body.slug);
  if (!slug) return null;
  const name = validateAgentName(body.name);
  if (!name) return null;
  const emoji = validateAgentEmoji(body.emoji);
  if (!emoji) return null;
  const theme = validateAgentTheme(body.theme);
  if (!theme) return null;

  let identity = '';
  let soul = '';
  let rules = '';
  if (body.identity !== undefined) {
    const parsed = validateAgentPersona(body.identity);
    if (parsed === null) return null;
    identity = parsed;
  }
  if (body.soul !== undefined) {
    const parsed = validateAgentPersona(body.soul);
    if (parsed === null) return null;
    soul = parsed;
  }
  if (body.rules !== undefined) {
    const parsed = validateAgentPersona(body.rules);
    if (parsed === null) return null;
    rules = parsed;
  }
  let enabled = true;
  if (body.enabled !== undefined) {
    const parsed = validateAgentEnabled(body.enabled);
    if (parsed === null) return null;
    enabled = parsed;
  }
  let sortOrder: number | null = null;
  if (body.sortOrder !== undefined) {
    const parsed = validateAgentSortOrder(body.sortOrder);
    if (parsed === null) return null;
    sortOrder = parsed;
  }
  return { slug, name, emoji, theme, identity, soul, rules, enabled, sortOrder };
}

/** 解析部分更新请求体：至少一项、仅白名单字段；slug / isDefault 等不可改字段一律 400。 */
export function validateAgentPatch(body: unknown): AgentPatchInput | null {
  if (!isRecord(body)) return null;
  const keys = Object.keys(body);
  if (keys.length === 0) return null;
  for (const key of keys) {
    if (!PATCH_FIELDS.has(key)) return null;
  }
  const patch: AgentPatchInput = {};
  if (body.name !== undefined) {
    const name = validateAgentName(body.name);
    if (!name) return null;
    patch.name = name;
  }
  if (body.emoji !== undefined) {
    const emoji = validateAgentEmoji(body.emoji);
    if (!emoji) return null;
    patch.emoji = emoji;
  }
  if (body.theme !== undefined) {
    const theme = validateAgentTheme(body.theme);
    if (!theme) return null;
    patch.theme = theme;
  }
  if (body.identity !== undefined) {
    const identity = validateAgentPersona(body.identity);
    if (identity === null) return null;
    patch.identity = identity;
  }
  if (body.soul !== undefined) {
    const soul = validateAgentPersona(body.soul);
    if (soul === null) return null;
    patch.soul = soul;
  }
  if (body.rules !== undefined) {
    const rules = validateAgentPersona(body.rules);
    if (rules === null) return null;
    patch.rules = rules;
  }
  if (body.enabled !== undefined) {
    const enabled = validateAgentEnabled(body.enabled);
    if (enabled === null) return null;
    patch.enabled = enabled;
  }
  if (body.sortOrder !== undefined) {
    const sortOrder = validateAgentSortOrder(body.sortOrder);
    if (sortOrder === null) return null;
    patch.sortOrder = sortOrder;
  }
  return patch;
}
