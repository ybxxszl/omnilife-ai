/**
 * 工具策略校验与生效计算（REQ-20261231-tools，D-058）：
 * 策略存于 Agent.toolPolicy，形状 { allow: string[] | null, deny: string[] }；null 为默认策略。
 * - deny 永远优先；
 * - allow 非空时仅列出的工具可用（写入类也可通过显式 allow 启用）；
 * - allow 为 null 时只读工具默认允许、写入类默认拒绝。
 * 合法返回规范化后的值，非法返回 null，由调用方统一映射为 400 VALIDATION_ERROR。
 */

import { ToolDefinition, ToolKind } from './tool-registry';

export const TOOL_NAME_MAX = 64;
export const TOOL_POLICY_LIST_MAX = 50;
const TOOL_NAME_PATTERN = /^[a-z][a-z0-9_-]*$/;

export interface ToolPolicy {
  allow: string[] | null;
  deny: string[];
}

export interface ToolPolicyPatch {
  allow?: string[] | null;
  deny?: string[];
}

export function defaultToolPolicy(): ToolPolicy {
  return { allow: null, deny: [] };
}

/** 工具名：去首尾空白后 1–64 字符，小写字母开头，仅小写字母、数字、下划线与连字符。 */
export function validateToolName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length < 1 || trimmed.length > TOOL_NAME_MAX) return null;
  if (!TOOL_NAME_PATTERN.test(trimmed)) return null;
  return trimmed;
}

/** 工具名清单：字符串数组，单项合法，去重后最多 50 个；非法返回 null。 */
export function validateToolNameList(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  if (value.length > TOOL_POLICY_LIST_MAX) return null;
  const seen = new Set<string>();
  for (const item of value) {
    const name = validateToolName(item);
    if (!name) return null;
    seen.add(name);
  }
  return [...seen];
}

/** 解析 PATCH 请求体：必须是对象且至少提供 allow 或 deny 之一；allow 可为 null（恢复默认策略）。 */
export function validateToolPolicyPatch(body: unknown): ToolPolicyPatch | null {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null;
  const record = body as Record<string, unknown>;
  const hasAllow = Object.prototype.hasOwnProperty.call(record, 'allow');
  const hasDeny = Object.prototype.hasOwnProperty.call(record, 'deny');
  if (!hasAllow && !hasDeny) return null;
  const patch: ToolPolicyPatch = {};
  if (hasAllow) {
    if (record.allow === null) {
      patch.allow = null;
    } else {
      const allow = validateToolNameList(record.allow);
      if (!allow) return null;
      patch.allow = allow;
    }
  }
  if (hasDeny) {
    const deny = validateToolNameList(record.deny);
    if (!deny) return null;
    patch.deny = deny;
  }
  return patch;
}

/** 把数据库中的 Json 值规范化为策略；缺失或形状非法回退默认策略（只读允许、写入拒绝）。 */
export function normalizeToolPolicy(value: unknown): ToolPolicy {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return defaultToolPolicy();
  const record = value as Record<string, unknown>;
  let allow: string[] | null = null;
  if (record.allow !== null && record.allow !== undefined) {
    const parsed = validateToolNameList(record.allow);
    if (!parsed) return defaultToolPolicy();
    allow = parsed;
  }
  let deny: string[] = [];
  if (record.deny !== undefined) {
    const parsed = validateToolNameList(record.deny);
    if (!parsed) return defaultToolPolicy();
    deny = parsed;
  }
  return { allow, deny };
}

/** 单个工具在给定策略下是否可用。 */
export function isToolAllowed(tool: { name: string; kind: ToolKind }, policy: ToolPolicy): boolean {
  if (policy.deny.includes(tool.name)) return false;
  if (policy.allow !== null) return policy.allow.includes(tool.name);
  return tool.kind === 'read';
}

/** 按注册顺序返回策略允许使用的工具。 */
export function resolveAvailableTools(registered: ToolDefinition[], policy: ToolPolicy): ToolDefinition[] {
  return registered.filter((tool) => isToolAllowed(tool, policy));
}
