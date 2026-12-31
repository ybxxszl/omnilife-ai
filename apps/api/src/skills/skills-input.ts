/**
 * 技能输入校验（REQ-20261231-skills，D-057）：
 * 合法返回规范化后的值，非法返回 null，由调用方统一映射为 400 VALIDATION_ERROR。
 */

import { validateMemoryQuery, validateSourceKey } from '../memory/memory-input';

export const SKILL_SLUG_MAX = 64;
export const SKILL_NAME_MAX = 120;
export const SKILL_DESCRIPTION_MAX = 2000;
export const SKILL_CONTENT_MAX = 200000;
export const SKILL_ATTACHMENT_MAX = 200;
export const SKILL_ATTACHMENTS_MAX = 200;

const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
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

/** 技能 slug：去首尾空白后 1–64 字符，仅小写字母、数字与连字符，且以字母或数字开头。 */
export function validateSkillSlug(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length < 1 || trimmed.length > SKILL_SLUG_MAX) return null;
  if (!SLUG_PATTERN.test(trimmed)) return null;
  return trimmed;
}

/** 技能名称：去首尾空白后 1–120 字符，无控制字符。 */
export function validateSkillName(value: unknown): string | null {
  return validateTrimmedText(value, SKILL_NAME_MAX, true);
}

/** 技能描述：去首尾空白后 1–2000 字符，允许换行，拒绝 NUL 等控制字符。 */
export function validateSkillDescription(value: unknown): string | null {
  return validateTrimmedText(value, SKILL_DESCRIPTION_MAX, false);
}

/** 技能正文：去首尾空白后 1–200000 字符，允许换行，拒绝 NUL 等控制字符。 */
export function validateSkillContent(value: unknown): string | null {
  return validateTrimmedText(value, SKILL_CONTENT_MAX, false);
}

/** 附件清单：字符串数组，单项去空白后 1–200 字符、无控制字符、相对路径（不以 / 开头、不含 .. 段）；去重后最多 200 项。 */
export function validateSkillAttachments(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const seen = new Set<string>();
  for (const item of value) {
    const normalized = validateTrimmedText(item, SKILL_ATTACHMENT_MAX, true);
    if (!normalized) return null;
    if (normalized.startsWith('/') || normalized.includes('\\')) return null;
    if (normalized.split('/').some((segment) => segment === '..' || segment === '')) return null;
    seen.add(normalized);
    if (seen.size > SKILL_ATTACHMENTS_MAX) return null;
  }
  return [...seen];
}

/** 启用状态：必须是布尔值。 */
export function validateSkillEnabled(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null;
}

/** 列表查询的启用过滤：接受 true/false 字符串（HTTP 查询参数）。 */
export function validateSkillEnabledQuery(value: unknown): boolean | null {
  if (value === 'true') return true;
  if (value === 'false') return false;
  return null;
}

/** 技能列表关键词：缺省或空串视为未提供；否则去首尾空白后 1–100 字符、无控制字符。 */
export function validateSkillQuery(value: unknown): string | null | undefined {
  return validateMemoryQuery(value);
}

/** 导入幂等键：与记忆导入共用校验（1–200 字符、无控制字符）。 */
export function validateSkillSourceKey(value: unknown): string | null {
  return validateSourceKey(value);
}
