/**
 * 内置工具注册表（REQ-20261231-tools，D-058）：
 * 工具以名称、说明、读写分类（kind）与 JSON Schema 参数声明；本批只注册内置只读工具，
 * 写入类工具默认拒绝（须显式列入 allow 且未 deny 才可用），确认交互随写入工具后续落地。
 */

export type ToolKind = 'read' | 'write';

export interface ToolParameterProperty {
  type: 'string' | 'number' | 'boolean';
  description: string;
  enum?: string[];
}

export interface ToolParametersSchema {
  type: 'object';
  properties: Record<string, ToolParameterProperty>;
  required: string[];
  additionalProperties: false;
}

export interface ToolDefinition {
  name: string;
  description: string;
  kind: ToolKind;
  parameters: ToolParametersSchema;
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
];

export function getBuiltinTool(name: string): ToolDefinition | undefined {
  return BUILTIN_TOOLS.find((tool) => tool.name === name);
}
