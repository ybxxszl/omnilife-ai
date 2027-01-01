/**
 * 后台任务定义（D-054，REQ-20261230-memory-autofill）：
 * - memory_extract：对话记忆提炼（事件驱动，完整回复落库后异步触发）；
 * - daily_autofill：每日记忆自动填充（定时，默认 01:00 Asia/Shanghai）。
 */

export const JOB_TYPES = ['memory_extract', 'daily_autofill'] as const;
export type JobTypeValue = (typeof JOB_TYPES)[number];

export const JOB_TIMEZONE = 'Asia/Shanghai';

export interface JobDefinition {
  type: JobTypeValue;
  name: string;
}

export const JOB_DEFINITIONS: JobDefinition[] = [
  { type: 'memory_extract', name: '对话记忆提炼' },
  { type: 'daily_autofill', name: '每日记忆自动填充' },
];

export function validateJobType(value: unknown): JobTypeValue | null {
  return typeof value === 'string' && (JOB_TYPES as readonly string[]).includes(value) ? (value as JobTypeValue) : null;
}

/** 每日自动填充调度说明（cron 展示用；实际触发按 MEMORY_AUTOFILL_HOUR 与 Asia/Shanghai 计算）。 */
export function dailyAutofillSchedule(hour: number): string {
  return `0 ${hour} * * *`;
}

/** 自动填充写入的共享记忆文档固定标识（每空间唯一，追加不覆盖人工内容）。 */
export const AUTO_SHARED_DOC_SOURCE_KEY = 'auto-fill:shared';
export const AUTO_SHARED_DOC_TITLE = '共享记忆（自动填充）';

/** 自动填充写入的知识库页面来源键前缀（按目标日期与序号幂等，D-070）。 */
export const AUTO_KNOWLEDGE_SOURCE_KEY_PREFIX = 'auto-fill:knowledge:';

export function autoKnowledgeSourceKey(date: string, index: number): string {
  return `${AUTO_KNOWLEDGE_SOURCE_KEY_PREFIX}${date}:${index}`;
}
