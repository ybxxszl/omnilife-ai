import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  buildPolicyPayload,
  defaultAllowedNames,
  formatSkillAttachments,
  initialSelectedTools,
  isCustomPolicy,
  parseSkillAttachments,
  SKILL_IMPORT_ACTION_LABELS,
  type RegisteredTool,
  type ToolPolicy,
} from '../src/lib/manage-types';

const TOOLS: RegisteredTool[] = [
  { name: 'read_skill', description: '读技能', kind: 'read', parameters: { type: 'object' } },
  { name: 'search_memory', description: '搜记忆', kind: 'read', parameters: { type: 'object' } },
  { name: 'save_memory', description: '存记忆', kind: 'write', parameters: { type: 'object' } },
  {
    name: 'mcp__docs__search',
    description: '外部搜索',
    kind: 'write',
    parameters: { type: 'object' },
    mcp: { serverName: 'docs', remoteName: 'search' },
  },
];

test('技能附件清单：每行一项，去空白、去空行、去重；数组转文本可回读', () => {
  assert.deepEqual(parseSkillAttachments('scripts/a.js\n  references/b.md  \n\nscripts/a.js\n'), [
    'scripts/a.js',
    'references/b.md',
  ]);
  assert.deepEqual(parseSkillAttachments('   \n\n'), []);
  assert.equal(formatSkillAttachments(['scripts/a.js', 'references/b.md']), 'scripts/a.js\nreferences/b.md');
  assert.deepEqual(parseSkillAttachments(formatSkillAttachments(['a', 'b'])), ['a', 'b']);
});

test('策略模式判定：allow 为 null 是默认策略，数组（含空数组）是自定义', () => {
  assert.equal(isCustomPolicy({ allow: null, deny: [] }), false);
  assert.equal(isCustomPolicy({ allow: null, deny: ['search_memory'] }), false);
  assert.equal(isCustomPolicy({ allow: ['read_skill'], deny: [] }), true);
  assert.equal(isCustomPolicy({ allow: [], deny: [] }), true);
});

test('策略请求体：默认策略清空 allow 与 deny；自定义去重后作为 allow 白名单', () => {
  assert.deepEqual(buildPolicyPayload('default', ['read_skill', 'save_memory']), { allow: null, deny: [] });
  assert.deepEqual(buildPolicyPayload('custom', ['save_memory', 'read_skill', 'save_memory']), {
    allow: ['save_memory', 'read_skill'],
    deny: [],
  });
  assert.deepEqual(buildPolicyPayload('custom', []), { allow: [], deny: [] });
});

test('默认策略勾选：只读工具可用，写入与外部工具不可用', () => {
  assert.deepEqual(defaultAllowedNames(TOOLS), ['read_skill', 'search_memory']);
  const policy: ToolPolicy = { allow: null, deny: [] };
  assert.deepEqual(
    initialSelectedTools(TOOLS, policy, ['read_skill', 'search_memory']),
    ['read_skill', 'search_memory'],
  );
  // 默认策略下 deny 掉只读工具时，按生效清单展示
  assert.deepEqual(initialSelectedTools(TOOLS, { allow: null, deny: ['search_memory'] }, ['read_skill']), ['read_skill']);
});

test('自定义授权勾选：取生效工具里仍在注册表中的项，忽略未知工具名', () => {
  const policy: ToolPolicy = { allow: ['save_memory', 'mcp__docs__search', 'unknown_tool'], deny: [] };
  assert.deepEqual(
    initialSelectedTools(TOOLS, policy, ['save_memory', 'mcp__docs__search']),
    ['save_memory', 'mcp__docs__search'],
  );
  assert.deepEqual(initialSelectedTools(TOOLS, { allow: [], deny: [] }, []), []);
});

test('技能导入覆盖更新文案（D-062）：update 动作为「更新」', () => {
  assert.equal(SKILL_IMPORT_ACTION_LABELS.update, '更新');
  assert.equal(SKILL_IMPORT_ACTION_LABELS.create, '创建');
  assert.equal(SKILL_IMPORT_ACTION_LABELS.skip, '跳过');
});
