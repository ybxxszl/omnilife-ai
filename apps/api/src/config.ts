import { ModelSettings, ModelSettingsError, parseModelSettings } from './chat/model-settings';

export interface AppConfig {
  databaseUrl: string;
  appOrigin: string;
  apiPort: number;
  cookieSecure: boolean;
  trustProxy: boolean;
  loginRateLimitMax: number;
  loginRateLimitWindowSec: number;
  /** 上下文预算（D-052 / D-057）：记忆分区、历史消息与技能分区的字符预算；0 表示关闭记忆注入 / 仅保留最新一条消息 / 关闭技能注入。 */
  contextMemoryBudgetChars: number;
  contextHistoryBudgetChars: number;
  contextSkillsBudgetChars: number;
  /** 自动摘要（D-064）：历史总字符数超过阈值且被预算裁剪时生成较早消息摘要；0 表示关闭（默认）。 */
  contextSummaryThresholdChars: number;
  /** 摘要输出最大字符数（D-064）：1–20000，默认 2000。 */
  contextSummaryMaxChars: number;
  /** 摘要输入最大字符数（D-064）：1–500000，默认 30000。 */
  contextSummaryMaxInputChars: number;
  /** 后台任务（D-054）：对话记忆提炼与每日自动填充开关（默认关闭），自动填充小时按 Asia/Shanghai（0–23，默认 1）。 */
  memoryAutoExtractEnabled: boolean;
  memoryAutofillEnabled: boolean;
  memoryAutofillHour: number;
  /** 工具调用总开关（D-058）：默认关闭；关闭时与 P3 行为一致（不向上游发送 tools、技能正文仍预注入）。 */
  toolsEnabled: boolean;
  /** 写入工具确认等待上限（D-059）：秒，默认 120，范围 1–600。 */
  toolConfirmationTtlSec: number;
  /** MCP 外部工具开关（D-060）：默认关闭；开启且 TOOLS_ENABLED=true 时解析并调用已启用的远程 MCP 服务工具。 */
  mcpEnabled: boolean;
  /** 单次 MCP HTTP 请求超时（D-060）：毫秒，默认 10000，范围 1000–60000。 */
  mcpTimeoutMs: number;
  /** 模型服务配置（D-031）：来自 MODEL_* 环境变量，null 表示未配置。 */
  modelSettings: ModelSettings | null;
  adminUsername?: string;
  adminPassword?: string;
}

export class ConfigError extends Error {}

const DEFAULT_API_PORT = '3001';
const DEFAULT_COOKIE_SECURE = 'true';
const DEFAULT_TRUST_PROXY = 'false';
const DEFAULT_LOGIN_RATE_LIMIT_MAX = '10';
const DEFAULT_LOGIN_RATE_LIMIT_WINDOW_SEC = '900';
const DEFAULT_CONTEXT_MEMORY_BUDGET_CHARS = '4000';
const DEFAULT_CONTEXT_HISTORY_BUDGET_CHARS = '12000';
const DEFAULT_CONTEXT_SKILLS_BUDGET_CHARS = '8000';
const CONTEXT_BUDGET_MAX = 500000;
const DEFAULT_CONTEXT_SUMMARY_THRESHOLD_CHARS = '0';
const DEFAULT_CONTEXT_SUMMARY_MAX_CHARS = '2000';
const CONTEXT_SUMMARY_MAX_CHARS_MAX = 20000;
const DEFAULT_CONTEXT_SUMMARY_MAX_INPUT_CHARS = '30000';
const DEFAULT_MEMORY_AUTO_EXTRACT_ENABLED = 'false';
const DEFAULT_MEMORY_AUTOFILL_ENABLED = 'false';
const DEFAULT_MEMORY_AUTOFILL_HOUR = '1';
const MEMORY_AUTOFILL_HOUR_MAX = 23;
const DEFAULT_TOOLS_ENABLED = 'false';
const DEFAULT_TOOL_CONFIRMATION_TTL_SEC = '120';
const TOOL_CONFIRMATION_TTL_MAX = 600;
const DEFAULT_MCP_ENABLED = 'false';
const DEFAULT_MCP_TIMEOUT_MS = '10000';
const MCP_TIMEOUT_MS_MIN = 1000;
const MCP_TIMEOUT_MS_MAX = 60000;

function parseBoolean(name: string, raw: string): boolean {
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  throw new ConfigError(`${name} 仅接受 true 或 false`);
}

function parsePositiveInt(name: string, raw: string, max?: number): number {
  if (!/^\d+$/.test(raw)) {
    throw new ConfigError(`${name} 必须为正整数`);
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1 || (max !== undefined && value > max)) {
    throw new ConfigError(
      max === undefined ? `${name} 必须为正整数` : `${name} 必须为 1–${max} 的正整数`,
    );
  }
  return value;
}

function parseBoundedInt(name: string, raw: string, min: number, max: number): number {
  if (!/^\d+$/.test(raw)) {
    throw new ConfigError(`${name} 必须为 ${min}–${max} 的整数`);
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new ConfigError(`${name} 必须为 ${min}–${max} 的整数`);
  }
  return value;
}

function parseNonNegativeInt(name: string, raw: string, max: number): number {
  if (!/^\d+$/.test(raw)) {
    throw new ConfigError(`${name} 必须为 0–${max} 的整数`);
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 0 || value > max) {
    throw new ConfigError(`${name} 必须为 0–${max} 的整数`);
  }
  return value;
}

/**
 * 解析并校验外部站点源：只允许 http(s)://host[:port]，不接受路径（仅 "/" 可接受）、查询或 hash。
 * 返回 URL.origin 规范化结果。
 */
export function parseAppOrigin(raw: string): string {
  if (!raw) {
    throw new ConfigError('APP_ORIGIN 缺失：必须配置为外部访问 Web 的站点源（如 http://localhost:3000）');
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ConfigError('APP_ORIGIN 必须为合法的 http(s) 源（不含路径、查询或 hash）');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ConfigError('APP_ORIGIN 必须为合法的 http(s) 源（不含路径、查询或 hash）');
  }
  if (url.username || url.password || (url.pathname !== '' && url.pathname !== '/') || url.search || url.hash) {
    throw new ConfigError('APP_ORIGIN 必须为合法的 http(s) 源（不含路径、查询或 hash）');
  }
  return url.origin;
}

function parseModelSettingsOrThrow(env: NodeJS.ProcessEnv): ModelSettings | null {
  try {
    return parseModelSettings(env);
  } catch (error) {
    if (error instanceof ModelSettingsError) throw new ConfigError(error.message);
    throw error;
  }
}

export function loadConfig(env: NodeJS.ProcessEnv): AppConfig {
  const databaseUrl = env.DATABASE_URL;
  if (!databaseUrl || !/^postgres(ql)?:\/\//.test(databaseUrl)) {
    throw new ConfigError('DATABASE_URL 缺失或格式非法（需要 postgresql:// 连接串）');
  }

  const appOrigin = parseAppOrigin(env.APP_ORIGIN ?? '');

  return {
    databaseUrl,
    appOrigin,
    apiPort: parsePositiveInt('API_PORT', env.API_PORT ?? DEFAULT_API_PORT, 65535),
    cookieSecure: parseBoolean('COOKIE_SECURE', env.COOKIE_SECURE ?? DEFAULT_COOKIE_SECURE),
    trustProxy: parseBoolean('TRUST_PROXY', env.TRUST_PROXY ?? DEFAULT_TRUST_PROXY),
    loginRateLimitMax: parsePositiveInt('LOGIN_RATE_LIMIT_MAX', env.LOGIN_RATE_LIMIT_MAX ?? DEFAULT_LOGIN_RATE_LIMIT_MAX),
    loginRateLimitWindowSec: parsePositiveInt(
      'LOGIN_RATE_LIMIT_WINDOW_SEC',
      env.LOGIN_RATE_LIMIT_WINDOW_SEC ?? DEFAULT_LOGIN_RATE_LIMIT_WINDOW_SEC,
    ),
    contextMemoryBudgetChars: parseNonNegativeInt(
      'CONTEXT_MEMORY_BUDGET_CHARS',
      env.CONTEXT_MEMORY_BUDGET_CHARS ?? DEFAULT_CONTEXT_MEMORY_BUDGET_CHARS,
      CONTEXT_BUDGET_MAX,
    ),
    contextHistoryBudgetChars: parseNonNegativeInt(
      'CONTEXT_HISTORY_BUDGET_CHARS',
      env.CONTEXT_HISTORY_BUDGET_CHARS ?? DEFAULT_CONTEXT_HISTORY_BUDGET_CHARS,
      CONTEXT_BUDGET_MAX,
    ),
    contextSkillsBudgetChars: parseNonNegativeInt(
      'CONTEXT_SKILLS_BUDGET_CHARS',
      env.CONTEXT_SKILLS_BUDGET_CHARS ?? DEFAULT_CONTEXT_SKILLS_BUDGET_CHARS,
      CONTEXT_BUDGET_MAX,
    ),
    contextSummaryThresholdChars: parseNonNegativeInt(
      'CONTEXT_SUMMARY_THRESHOLD_CHARS',
      env.CONTEXT_SUMMARY_THRESHOLD_CHARS ?? DEFAULT_CONTEXT_SUMMARY_THRESHOLD_CHARS,
      CONTEXT_BUDGET_MAX,
    ),
    contextSummaryMaxChars: parseBoundedInt(
      'CONTEXT_SUMMARY_MAX_CHARS',
      env.CONTEXT_SUMMARY_MAX_CHARS ?? DEFAULT_CONTEXT_SUMMARY_MAX_CHARS,
      1,
      CONTEXT_SUMMARY_MAX_CHARS_MAX,
    ),
    contextSummaryMaxInputChars: parseBoundedInt(
      'CONTEXT_SUMMARY_MAX_INPUT_CHARS',
      env.CONTEXT_SUMMARY_MAX_INPUT_CHARS ?? DEFAULT_CONTEXT_SUMMARY_MAX_INPUT_CHARS,
      1,
      CONTEXT_BUDGET_MAX,
    ),
    memoryAutoExtractEnabled: parseBoolean(
      'MEMORY_AUTO_EXTRACT_ENABLED',
      env.MEMORY_AUTO_EXTRACT_ENABLED ?? DEFAULT_MEMORY_AUTO_EXTRACT_ENABLED,
    ),
    memoryAutofillEnabled: parseBoolean(
      'MEMORY_AUTOFILL_ENABLED',
      env.MEMORY_AUTOFILL_ENABLED ?? DEFAULT_MEMORY_AUTOFILL_ENABLED,
    ),
    memoryAutofillHour: parseNonNegativeInt(
      'MEMORY_AUTOFILL_HOUR',
      env.MEMORY_AUTOFILL_HOUR ?? DEFAULT_MEMORY_AUTOFILL_HOUR,
      MEMORY_AUTOFILL_HOUR_MAX,
    ),
    toolsEnabled: parseBoolean('TOOLS_ENABLED', env.TOOLS_ENABLED ?? DEFAULT_TOOLS_ENABLED),
    toolConfirmationTtlSec: parsePositiveInt(
      'TOOL_CONFIRMATION_TTL_SEC',
      env.TOOL_CONFIRMATION_TTL_SEC ?? DEFAULT_TOOL_CONFIRMATION_TTL_SEC,
      TOOL_CONFIRMATION_TTL_MAX,
    ),
    mcpEnabled: parseBoolean('MCP_ENABLED', env.MCP_ENABLED ?? DEFAULT_MCP_ENABLED),
    mcpTimeoutMs: parseBoundedInt(
      'MCP_TIMEOUT_MS',
      env.MCP_TIMEOUT_MS ?? DEFAULT_MCP_TIMEOUT_MS,
      MCP_TIMEOUT_MS_MIN,
      MCP_TIMEOUT_MS_MAX,
    ),
    modelSettings: parseModelSettingsOrThrow(env),
    adminUsername: env.ADMIN_USERNAME,
    adminPassword: env.ADMIN_PASSWORD,
  };
}

export const SESSION_COOKIE_NAME = 'omnilife_session';
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const SESSION_IDLE_TIMEOUT_MS = 24 * 60 * 60 * 1000;
export const SESSION_RENEWAL_THROTTLE_MS = 5 * 60 * 1000;
export const SESSION_MAX_AGE_SEC = 7 * 24 * 60 * 60;
