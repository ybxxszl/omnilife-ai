/**
 * 工具注册表（REQ-20261231-tools，D-058；REQ-20261231-tool-write，D-059；REQ-20261231-mcp，D-060；REQ-20261231-gap-fill，D-062）：
 * 工具以名称、说明、读写分类（kind）与 JSON Schema 参数声明；内置工具含只读（read_skill/search_memory/get_current_time）
 * 与写入（save_memory/append_daily_note/save_shared_memory/save_knowledge_page）；外部 MCP 工具由 McpService 动态注册（kind=write，带 mcp 来源信息），
 * 写入类与外部工具默认拒绝（须显式列入 allow 且未 deny 才可用），调用前经用户确认。
 */

export type ToolKind = 'read' | 'write';

export interface ToolParameterProperty {
  type: 'string' | 'number' | 'boolean' | 'array';
  description: string;
  enum?: string[];
  /** 仅 type=array 时有效：元素类型。 */
  items?: { type: 'string' };
}

export type ToolParametersSchema = {
  type: 'object';
  properties: Record<string, ToolParameterProperty>;
  required: string[];
  additionalProperties: false;
};

/** 外部 MCP 工具的参数 schema 来自远程 inputSchema，形状不固定。 */
export type ToolParameters = Record<string, unknown>;

export interface ToolDefinition {
  name: string;
  description: string;
  kind: ToolKind;
  parameters: ToolParameters;
  /** 外部 MCP 工具来源（D-060）；内置工具无此字段。 */
  mcp?: { serverName: string; remoteName: string };
}

export const BUILTIN_TOOLS: ToolDefinition[] = [
  {
    name: 'read_skill',
    description: '按 slug 读取当前助手可见的已启用技能的完整正文与附件清单。需要某个技能的具体步骤时调用。',
    kind: 'read',
    parameters: {
      type: 'object',
      properties: {
        slug: { type: 'string', description: '技能 slug（见技能目录）' },
      },
      required: ['slug'],
      additionalProperties: false,
    },
  },
  {
    name: 'search_memory',
    description: '在当前助手的私有记忆、共享记忆与知识库页面中按关键词检索，返回带来源标注的结果。',
    kind: 'read',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '检索关键词，1–100 字符' },
        limit: { type: 'number', description: '每类最多返回条数，1–10 的整数，默认 5' },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_current_time',
    description: '获取当前日期与时间（Asia/Shanghai）。',
    kind: 'read',
    parameters: {
      type: 'object',
      properties: {},
      required: [],
      additionalProperties: false,
    },
  },
  {
    name: 'save_memory',
    description: '把一条值得长期记住的信息保存为当前助手的私有记忆。需要用户确认后才会写入。',
    kind: 'write',
    parameters: {
      type: 'object',
      properties: {
        content: { type: 'string', description: '要保存的记忆内容，1–1000 字符' },
        kind: {
          type: 'string',
          description: '记忆类型，默认 fact',
          enum: ['fact', 'preference', 'lesson', 'decision'],
        },
      },
      required: ['content'],
      additionalProperties: false,
    },
  },
  {
    name: 'append_daily_note',
    description: '把一段内容追加到当前助手今天的每日日记。需要用户确认后才会写入。',
    kind: 'write',
    parameters: {
      type: 'object',
      properties: {
        content: { type: 'string', description: '要追加到今日日记的内容，1–2000 字符' },
      },
      required: ['content'],
      additionalProperties: false,
    },
  },
  {
    name: 'save_shared_memory',
    description: '把一条值得所有助手共同记住的信息保存为共享记忆（全助手可见）。需要用户确认后才会写入。',
    kind: 'write',
    parameters: {
      type: 'object',
      properties: {
        content: { type: 'string', description: '要保存的共享记忆内容，1–1000 字符' },
        kind: {
          type: 'string',
          description: '记忆类型，默认 fact',
          enum: ['fact', 'preference', 'lesson', 'decision'],
        },
      },
      required: ['content'],
      additionalProperties: false,
    },
  },
  {
    name: 'save_knowledge_page',
    description: '把一段结构化的知识保存为知识库页面（标题、正文、可选类型与标签）。需要用户确认后才会写入。',
    kind: 'write',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: '知识页标题，1–200 字符' },
        body: { type: 'string', description: '知识页正文，1–20000 字符' },
        pageType: {
          type: 'string',
          description: '知识页类型，默认 synthesis',
          enum: ['concept', 'entity', 'source', 'synthesis', 'report'],
        },
        tags: {
          type: 'array',
          description: '标签列表，可选，去重后最多 32 个且单个 1–32 字符',
          items: { type: 'string' },
        },
      },
      required: ['title', 'body'],
      additionalProperties: false,
    },
  },
];

export function getBuiltinTool(name: string): ToolDefinition | undefined {
  return BUILTIN_TOOLS.find((tool) => tool.name === name);
}
