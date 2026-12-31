/** 记忆管理界面共用类型、选项与文案映射（与 `/api/memory/*` 返回结构一致）。 */

export interface MemoryEntryItem {
  id: string;
  agentId: string | null;
  kind: string;
  content: string;
  tags: string[];
  privacyTier: string;
  source: string;
  confidence: number;
  status: string;
  createdAt: string;
  updatedAt: string;
}

export interface MemoryDocumentItem {
  id: string;
  agentId: string | null;
  kind: string;
  title: string;
  content: string;
  sourceKey: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DailyNoteItem {
  id: string;
  agentId: string;
  date: string;
  content: string;
  createdAt: string;
  updatedAt: string;
}

export interface KnowledgePageItem {
  id: string;
  pageType: string;
  title: string;
  tags: string[];
  status: string;
  body: string;
  sourceIds: string[];
  sourceKey: string | null;
  createdAt: string;
  updatedAt: string;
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

/** 用户画像响应（D-062）：无记录时 content=''、updatedAt=null。 */
export interface UserProfileResponse {
  profile: {
    content: string;
    updatedAt: string | null;
  };
}

export interface ImportReportItem {
  type: string;
  action: string;
  source: string;
  target?: string;
  reason?: string;
  detail?: string;
}

export interface ImportWarning {
  source: string;
  code: string;
  detail: string;
}

export interface ImportReport {
  dryRun: boolean;
  sourceDir: string;
  summary: ImportSummary;
  warnings: ImportWarning[];
  items: ImportReportItem[];
  itemsTruncated: boolean;
}

export interface ExportFileItem {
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
  files: ExportFileItem[];
}

export const MEMORY_TOPIC_TAGS = ['健康', '财务', '工作', '人脉', '生活', '笔记', '资料', '归档'] as const;

export const ENTRY_KIND_OPTIONS = [
  { value: 'fact', label: '事实' },
  { value: 'preference', label: '偏好' },
  { value: 'lesson', label: '教训' },
  { value: 'decision', label: '决定' },
] as const;

export const ENTRY_STATUS_OPTIONS = [
  { value: 'active', label: '启用' },
  { value: 'archived', label: '归档' },
  { value: 'superseded', label: '已替代' },
] as const;

export const DOCUMENT_KIND_OPTIONS = [
  { value: 'memory', label: '长期记忆' },
  { value: 'shared', label: '共享记忆' },
] as const;

export const KNOWLEDGE_TYPE_OPTIONS = [
  { value: 'concept', label: '概念' },
  { value: 'entity', label: '实体' },
  { value: 'source', label: '资料' },
  { value: 'synthesis', label: '综述' },
  { value: 'report', label: '报告' },
] as const;

export const KNOWLEDGE_STATUS_OPTIONS = [
  { value: 'active', label: '启用' },
  { value: 'draft', label: '草稿' },
  { value: 'archived', label: '归档' },
] as const;

export const ENTRY_SOURCE_LABELS: Record<string, string> = {
  manual: '手动添加',
  conversation: '对话提炼',
  task: '任务',
  import: '导入',
  tool: '工具',
};

export const IMPORT_ACTION_LABELS: Record<string, string> = {
  create: '创建',
  update: '更新',
  delete: '删除',
  unchanged: '无变化',
  skip: '跳过',
  ignore: '忽略',
  error: '失败',
};

export const IMPORT_TYPE_LABELS: Record<string, string> = {
  memory_document: '记忆文档',
  document: '记忆文档',
  daily_note: '每日日记',
  knowledge_page: '知识库页面',
  user_profile: '用户画像',
};

export const IMPORT_IGNORE_REASON_LABELS: Record<string, string> = {
  EXISTING: '已存在',
  EXTRA_PART: '多余旧分段',
  EMPTY: '空文件',
  UNKNOWN_AGENT: '未知助手',
  USER_PROFILE_MAIN_ONLY: '仅 main 的 USER.md',
  EXCLUDED_BY_POLICY: '按策略排除',
  HIDDEN_SKIPPED: '隐藏项',
  SYMLINK_SKIPPED: '符号链接',
  OUT_OF_SCOPE: '不在导入范围',
  UNSUPPORTED_DIR: '不支持的子目录',
  UNSUPPORTED_FILE: '不支持的文件',
  NOT_A_DATE: '非日期文件名',
  NOT_KNOWLEDGE_PAGE: '不是知识页',
  MISSING_PAGE_TYPE: '缺少 pageType',
  NO_FRONTMATTER: '缺少 frontmatter',
  EMPTY_BODY: '正文为空',
  FILE_TOO_LARGE: '文件过大',
  READ_FAILED: '读取失败',
  READ_DIR_FAILED: '目录读取失败',
  PATH_ESCAPE: '路径越界',
  NOT_A_FILE: '不是普通文件',
  EMPTY_CONTENT: '内容为空',
  EMPTY_PAGE_BODY: '正文为空',
  INVALID_PAGE_TYPE: '类型不合法',
};

export function labelOf(options: readonly { value: string; label: string }[], value: string): string {
  return options.find((option) => option.value === value)?.label ?? value;
}

export function agentLabel(agents: { id: string; name: string; emoji?: string }[], agentId: string | null): string {
  if (!agentId) return '共享';
  const agent = agents.find((item) => item.id === agentId);
  if (!agent) return '未知助手';
  return agent.emoji ? `${agent.emoji} ${agent.name}` : agent.name;
}

export const MEMORY_ERROR_TEXT: Record<string, string> = {
  VALIDATION_ERROR: '这些内容没填对：检查一下必填项和长度限制，再试一次。',
  NOT_FOUND: '这条内容找不到了，可能已经被删掉了。',
  UNAUTHENTICATED: '登录已失效，请重新登录。',
  FORBIDDEN_ORIGIN: '页面来源校验没通过，刷新页面再试一次。',
  UPSTREAM_ERROR: '外部服务调用失败：检查一下服务地址和网络，或者稍后再试。',
};

export const SERVICE_UNAVAILABLE_TEXT = '服务暂时不可用，你的登录还在。稍等几秒再试一次。';
export const NETWORK_ERROR_TEXT = '网络连不上，稍后再试一次。';
export const UNKNOWN_ACTION_ERROR_TEXT = '这次操作没成功，稍后再试一次。';
