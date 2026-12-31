import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ToolDefinition } from '../../src/tools/tool-registry';
import {
  defaultToolPolicy,
  isToolAllowed,
  normalizeToolPolicy,
  resolveAvailableTools,
  TOOL_POLICY_LIST_MAX,
  validateToolName,
  validateToolNameList,
  validateToolPolicyPatch,
} from '../../src/tools/tools-input';

function tool(name: string, kind: 'read' | 'write'): ToolDefinition {
  return {
    name,
    description: `${name} 说明`,
    kind,
    parameters: { type: 'object', properties: {}, required: [], additionalProperties: false },
  };
}

const REGISTERED: ToolDefinition[] = [
  tool('read_skill', 'read'),
  tool('search_memory', 'read'),
  tool('get_current_time', 'read'),
  tool('write_note', 'write'),
];

test('validateToolName：小写字母开头，1–64 字符，仅小写字母、数字、下划线与连字符', () => {
  assert.equal(validateToolName('read_skill'), 'read_skill');
  assert.equal(validateToolName('  search-memory  '), 'search-memory');
  assert.equal(validateToolName('a'), 'a');
  assert.equal(validateToolName('a'.repeat(64)), 'a'.repeat(64));
  for (const bad of ['', '   ', '1tool', 'Read_Skill', 'tool name', 'tool.name', 'a'.repeat(65), '工具', 123, null, undefined]) {
    assert.equal(validateToolName(bad), null, `应拒绝：${String(bad)}`);
  }
});

test('validateToolNameList：去重保序、最多 50 项，非法项或非数组返回 null', () => {
  assert.deepEqual(validateToolNameList(['read_skill', 'read_skill', 'search_memory']), ['read_skill', 'search_memory']);
  assert.deepEqual(validateToolNameList([]), []);
  assert.equal(validateToolNameList(['ok', 'Bad Name']), null);
  assert.equal(validateToolNameList('read_skill'), null);
  assert.equal(validateToolNameList(null), null);
  const max = Array.from({ length: TOOL_POLICY_LIST_MAX }, (_, i) => `tool_${i}`);
  assert.equal(validateToolNameList(max)?.length, TOOL_POLICY_LIST_MAX);
  assert.equal(validateToolNameList([...max, 'one_more']), null);
});

test('validateToolPolicyPatch：至少提供 allow 或 deny；allow 可为 null；空体或非法 400 语义返回 null', () => {
  assert.deepEqual(validateToolPolicyPatch({ allow: null }), { allow: null });
  assert.deepEqual(validateToolPolicyPatch({ allow: ['read_skill'] }), { allow: ['read_skill'] });
  assert.deepEqual(validateToolPolicyPatch({ deny: ['search_memory'] }), { deny: ['search_memory'] });
  assert.deepEqual(validateToolPolicyPatch({ allow: ['read_skill'], deny: [] }), {
    allow: ['read_skill'],
    deny: [],
  });
  for (const bad of [
    null,
    undefined,
    'x',
    [],
    {},
    { other: 1 },
    { allow: 'read_skill' },
    { allow: ['Bad'] },
    { allow: 1 },
    { deny: null },
    { deny: 'search_memory' },
    { deny: ['bad name'] },
    { allow: Array.from({ length: TOOL_POLICY_LIST_MAX + 1 }, (_, i) => `t${i}`) },
  ]) {
    assert.equal(validateToolPolicyPatch(bad), null, `应拒绝：${JSON.stringify(bad)?.slice(0, 40)}`);
  }
});

test('normalizeToolPolicy：null 或非法形状回退默认策略；合法策略规范化', () => {
  assert.deepEqual(normalizeToolPolicy(null), defaultToolPolicy());
  assert.deepEqual(normalizeToolPolicy(undefined), defaultToolPolicy());
  assert.deepEqual(normalizeToolPolicy('x'), defaultToolPolicy());
  assert.deepEqual(normalizeToolPolicy([]), defaultToolPolicy());
  assert.deepEqual(normalizeToolPolicy({ allow: 'bad' }), defaultToolPolicy());
  assert.deepEqual(normalizeToolPolicy({ deny: 'bad' }), defaultToolPolicy());
  assert.deepEqual(normalizeToolPolicy({ allow: null, deny: [] }), { allow: null, deny: [] });
  assert.deepEqual(normalizeToolPolicy({ allow: ['read_skill', 'read_skill'], deny: ['search_memory'] }), {
    allow: ['read_skill'],
    deny: ['search_memory'],
  });
  // 缺失字段按默认补齐
  assert.deepEqual(normalizeToolPolicy({ deny: ['search_memory'] }), { allow: null, deny: ['search_memory'] });
  assert.deepEqual(normalizeToolPolicy({ allow: ['get_current_time'] }), { allow: ['get_current_time'], deny: [] });
});

test('resolveAvailableTools：默认只读允许、写入拒绝；deny 优先；allow 非空仅列出的工具可用', () => {
  const defaultPolicy = defaultToolPolicy();
  assert.deepEqual(
    resolveAvailableTools(REGISTERED, defaultPolicy).map((item) => item.name),
    ['read_skill', 'search_memory', 'get_current_time'],
  );
  assert.equal(isToolAllowed(REGISTERED[3], defaultPolicy), false);

  // deny 排除只读工具
  assert.deepEqual(
    resolveAvailableTools(REGISTERED, { allow: null, deny: ['search_memory'] }).map((item) => item.name),
    ['read_skill', 'get_current_time'],
  );

  // allow 非空：只列出的可用（只读或写入）
  assert.deepEqual(
    resolveAvailableTools(REGISTERED, { allow: ['read_skill', 'write_note'], deny: [] }).map((item) => item.name),
    ['read_skill', 'write_note'],
  );
  assert.deepEqual(resolveAvailableTools(REGISTERED, { allow: [], deny: [] }), []);

  // 写入类显式列入 allow 才可用；同时列入 deny 时 deny 优先
  assert.deepEqual(
    resolveAvailableTools(REGISTERED, { allow: ['write_note'], deny: ['write_note'] }),
    [],
  );
  // allow 非空但未列出的只读工具也不可用
  assert.deepEqual(
    resolveAvailableTools(REGISTERED, { allow: ['get_current_time'], deny: [] }).map((item) => item.name),
    ['get_current_time'],
  );
  // allow 与 deny 同时含某工具：deny 优先
  assert.deepEqual(
    resolveAvailableTools(REGISTERED, { allow: ['read_skill'], deny: ['read_skill'] }),
    [],
  );
});
