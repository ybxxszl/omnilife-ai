/**
 * 平台管理界面共用类型、选项与纯函数（REQ-20261231-manage-console，D-061）：
 * 与 `/api/agents/*`、`/api/skills/*`、`/api/mcp-servers/*`、`/api/tools/*` 返回结构一致。
 */

export interface ManagedAgent {
  id: string;
  slug: string;
  name: string;
  emoji: string;
  theme: string;
  isDefault: boolean;
  enabled: boolean;
  sortOrder: number;
  identityLength: number;
  soulLength: number;
  rulesLength: number;
  updatedAt: string;
}

export interface AgentDetail {
  id: string;
  slug: string;
  name: string;
  emoji: string;
  theme: string;
  isDefault: boolean;
  enabled: boolean;
  sortOrder: number;
  identity: string;
  soul: string;
  rules: string;
  createdAt: string;
  updatedAt: string;
}

export interface SkillSummaryItem {
  id: string;
  agentId: string | null;
  slug: string;
  name: string;
  description: string;
  attachmentCount: number;
  enabled: boolean;
  sourceKey: string | null;
  contentLength: number;
  createdAt: string;
  updatedAt: string;
}

export interface SkillDetail {
  id: string;
  agentId: string | null;
  slug: string;
  name: string;
  description: string;
  content: string;
  attachments: string[];
  enabled: boolean;
  sourceKey: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SkillImportSummary {
  sourceFiles: number;
  skillsCreated: number;
  skillsUpdated: number;
  skillsSkipped: number;
  ignored: number;
  errors: number;
}

export interface SkillImportReportItem {
  type: string;
  action: string;
  source: string;
  target?: string;
  reason?: string;
  detail?: string;
}

export interface SkillImportWarning {
  source: string;
  code: string;
  detail: string;
}

export interface SkillImportReport {
  dryRun: boolean;
  sourceDir: string;
  summary: SkillImportSummary;
  warnings: SkillImportWarning[];
  items: SkillImportReportItem[];
  itemsTruncated: boolean;
}

export interface RegisteredTool {
  name: string;
  description: string;
  kind: 'read' | 'write';
  parameters: Record<string, unknown>;
  mcp?: { serverName: string; remoteName: string };
}

export interface ToolCatalog {
  enabled: boolean;
  mcpEnabled: boolean;
  tools: RegisteredTool[];
}

export interface ToolPolicy {
  allow: string[] | null;
  deny: string[];
}

export interface ToolPolicyResponse {
  toolPolicy: ToolPolicy;
  tools: string[];
}

export interface McpServerItem {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
  hasToken: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface McpProbeTool {
  name: string;
  remoteName: string;
  description: string;
  kind: 'write';
}

export interface McpProbeResponse {
  server: McpServerItem;
  tools: McpProbeTool[];
}

export const TOOL_KIND_LABELS: Record<string, string> = {
  read: '只读',
  write: '写入（需确认）',
};

export const SKILL_IMPORT_ACTION_LABELS: Record<string, string> = {
  create: '创建',
  update: '更新',
  skip: '跳过',
  ignore: '忽略',
  error: '失败',
};

export const SKILL_IMPORT_REASON_LABELS: Record<string, string> = {
  EXISTING: '已存在',
  SLUG_CONFLICT: '同范围 slug 冲突',
  NO_SKILL_MD: '缺少 SKILL.md',
  FILE_TOO_LARGE: '文件过大',
  UNKNOWN_AGENT: '未知助手',
  OUT_OF_SCOPE: '不在导入范围',
  SYMLINK_SKIPPED: '符号链接',
  HIDDEN_SKIPPED: '隐藏项',
  READ_DIR_FAILED: '目录读取失败',
  READ_FAILED: '读取失败',
  NOT_A_FILE: '不是普通文件',
  NO_FRONTMATTER: '缺少 frontmatter',
  MISSING_NAME: '缺少 name',
  MISSING_DESCRIPTION: '缺少 description',
  INVALID_NAME: 'name 不合法',
  INVALID_DESCRIPTION: 'description 不合法',
  INVALID_SLUG: 'slug 不合法',
  INVALID_CONTENT: '正文为空',
  EMPTY_BODY: '正文为空',
};

/** 附件清单文本（每行一项）→ 去空白、去重后的数组。 */
export function parseSkillAttachments(text: string): string[] {
  const seen = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed) seen.add(trimmed);
  }
  return [...seen];
}

/** 附件清单数组 → 每行一项的文本。 */
export function formatSkillAttachments(attachments: string[]): string {
  return attachments.join('\n');
}

/** 策略是否自定义（allow 非 null）；默认策略（allow=null）下只读工具可用、写入与外部工具拒绝。 */
export function isCustomPolicy(policy: ToolPolicy): boolean {
  return policy.allow !== null;
}

/** 工具授权表单 → PATCH 请求体：默认策略清空 allow 与 deny，自定义以勾选清单作为 allow 白名单。 */
export function buildPolicyPayload(
  mode: 'default' | 'custom',
  selected: string[],
): { allow: string[] | null; deny: string[] } {
  if (mode === 'default') return { allow: null, deny: [] };
  return { allow: [...new Set(selected)], deny: [] };
}

/** 默认策略下可用的工具名（只读工具）。 */
export function defaultAllowedNames(tools: RegisteredTool[]): string[] {
  return tools.filter((tool) => tool.kind === 'read').map((tool) => tool.name);
}

/** 工具在授权表单里的初始勾选集合：自定义取 allow 生效清单，默认取只读工具。 */
export function initialSelectedTools(tools: RegisteredTool[], policy: ToolPolicy, effective: string[]): string[] {
  if (policy.allow !== null) {
    const known = new Set(tools.map((tool) => tool.name));
    return effective.filter((name) => known.has(name));
  }
  const effectiveSet = new Set(effective);
  return defaultAllowedNames(tools).filter((name) => effectiveSet.has(name));
}
