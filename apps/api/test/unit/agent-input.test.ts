import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  AGENT_EMOJI_MAX,
  AGENT_NAME_MAX,
  AGENT_PERSONA_MAX,
  AGENT_SLUG_MAX,
  AGENT_SORT_ORDER_MAX,
  AGENT_THEME_MAX,
  validateAgentCreate,
  validateAgentEmoji,
  validateAgentEnabled,
  validateAgentName,
  validateAgentPatch,
  validateAgentPersona,
  validateAgentSlug,
  validateAgentSortOrder,
  validateAgentTheme,
} from '../../src/agents/agent-input';

test('助手 slug：小写字母开头，仅小写字母/数字/下划线/连字符，1–24 字符', () => {
  assert.equal(validateAgentSlug('a'), 'a');
  assert.equal(validateAgentSlug('  helper_2-x  '), 'helper_2-x');
  assert.equal(validateAgentSlug('a'.repeat(AGENT_SLUG_MAX)), 'a'.repeat(AGENT_SLUG_MAX));
  assert.equal(validateAgentSlug('a'.repeat(AGENT_SLUG_MAX + 1)), null);
  for (const raw of ['', '   ', 'Helper', '1helper', '-helper', '_helper', 'a b', '助手', 'a/b', 1, null, undefined]) {
    assert.equal(validateAgentSlug(raw), null, `应拒绝：${String(raw)}`);
  }
});

test('助手名称、emoji 与主题：去首尾空白、长度上限与拒绝控制字符', () => {
  assert.equal(validateAgentName('  小助手  '), '小助手');
  assert.equal(validateAgentName('a'.repeat(AGENT_NAME_MAX)), 'a'.repeat(AGENT_NAME_MAX));
  assert.equal(validateAgentName('a'.repeat(AGENT_NAME_MAX + 1)), null);
  assert.equal(validateAgentName('带\n换行'), null);
  assert.equal(validateAgentName(''), null);
  assert.equal(validateAgentName(12), null);

  assert.equal(validateAgentEmoji(' 🥟 '), '🥟');
  assert.equal(validateAgentEmoji('🧑‍💻'), '🧑‍💻');
  assert.equal(validateAgentEmoji('😀'.repeat(AGENT_EMOJI_MAX)), '😀'.repeat(AGENT_EMOJI_MAX));
  assert.equal(validateAgentEmoji('😀'.repeat(AGENT_EMOJI_MAX + 1)), null);
  for (const raw of ['', '   ', '带\u0007响铃', 123, null, undefined]) {
    assert.equal(validateAgentEmoji(raw), null, `应拒绝：${String(raw)}`);
  }

  assert.equal(validateAgentTheme('  温暖的助手  '), '温暖的助手');
  assert.equal(validateAgentTheme('a'.repeat(AGENT_THEME_MAX)), 'a'.repeat(AGENT_THEME_MAX));
  assert.equal(validateAgentTheme('a'.repeat(AGENT_THEME_MAX + 1)), null);
  assert.equal(validateAgentTheme('带\u0000空字符'), null);
  assert.equal(validateAgentTheme('   '), null);
  assert.equal(validateAgentTheme(null), null);
});

test('人格正文：允许空串与换行缩进，上限 8000 字符，拒绝其他控制字符', () => {
  assert.equal(validateAgentPersona(''), '');
  assert.equal(validateAgentPersona('  第一行\n第二行\t缩进  '), '第一行\n第二行\t缩进');
  assert.equal(validateAgentPersona('a'.repeat(AGENT_PERSONA_MAX)), 'a'.repeat(AGENT_PERSONA_MAX));
  assert.equal(validateAgentPersona('a'.repeat(AGENT_PERSONA_MAX + 1)), null);
  assert.equal(validateAgentPersona('含\u0000空字符'), null);
  assert.equal(validateAgentPersona('含\u0007响铃'), null);
  assert.equal(validateAgentPersona(42), null);
  assert.equal(validateAgentPersona(null), null);
});

test('启用状态与排序号：布尔与 0–1000 整数', () => {
  assert.equal(validateAgentEnabled(true), true);
  assert.equal(validateAgentEnabled(false), false);
  assert.equal(validateAgentEnabled('true'), null);
  assert.equal(validateAgentEnabled(1), null);

  assert.equal(validateAgentSortOrder(0), 0);
  assert.equal(validateAgentSortOrder(AGENT_SORT_ORDER_MAX), AGENT_SORT_ORDER_MAX);
  assert.equal(validateAgentSortOrder(AGENT_SORT_ORDER_MAX + 1), null);
  assert.equal(validateAgentSortOrder(-1), null);
  assert.equal(validateAgentSortOrder(1.5), null);
  assert.equal(validateAgentSortOrder('1'), null);
});

test('创建请求体：白名单字段、必填项、默认值与拒绝未知字段（含 isDefault）', () => {
  const created = validateAgentCreate({
    slug: 'helper',
    name: '小助手',
    emoji: '🧭',
    theme: '帮忙整理资料',
  });
  assert.deepEqual(created, {
    slug: 'helper',
    name: '小助手',
    emoji: '🧭',
    theme: '帮忙整理资料',
    identity: '',
    soul: '',
    rules: '',
    enabled: true,
    sortOrder: null,
  });

  const full = validateAgentCreate({
    slug: 'helper',
    name: ' 小助手 ',
    emoji: '🧭',
    theme: ' 帮忙整理资料 ',
    identity: ' 定位 ',
    soul: ' 气质 ',
    rules: ' 规则 ',
    enabled: false,
    sortOrder: 9,
  });
  assert.deepEqual(full, {
    slug: 'helper',
    name: '小助手',
    emoji: '🧭',
    theme: '帮忙整理资料',
    identity: '定位',
    soul: '气质',
    rules: '规则',
    enabled: false,
    sortOrder: 9,
  });

  for (const body of [
    null,
    [],
    'text',
    {},
    { slug: 'helper', name: '小助手', emoji: '🧭' },
    { slug: 'helper', name: '小助手', emoji: '🧭', theme: '主题', isDefault: true },
    { slug: 'helper', name: '小助手', emoji: '🧭', theme: '主题', unknown: 1 },
    { slug: 'Bad', name: '小助手', emoji: '🧭', theme: '主题' },
    { slug: 'helper', name: '', emoji: '🧭', theme: '主题' },
    { slug: 'helper', name: '小助手', emoji: '', theme: '主题' },
    { slug: 'helper', name: '小助手', emoji: '🧭', theme: '主题', identity: 1 },
    { slug: 'helper', name: '小助手', emoji: '🧭', theme: '主题', enabled: 'yes' },
    { slug: 'helper', name: '小助手', emoji: '🧭', theme: '主题', sortOrder: -1 },
  ]) {
    assert.equal(validateAgentCreate(body), null, `应拒绝：${JSON.stringify(body)}`);
  }
});

test('部分更新请求体：至少一项、仅可改字段，slug/isDefault/toolPolicy 等不可改', () => {
  assert.deepEqual(validateAgentPatch({ name: ' 新名字 ' }), { name: '新名字' });
  assert.deepEqual(validateAgentPatch({ enabled: false }), { enabled: false });
  assert.deepEqual(validateAgentPatch({ identity: '', soul: '气质', rules: '规则', sortOrder: 3 }), {
    identity: '',
    soul: '气质',
    rules: '规则',
    sortOrder: 3,
  });

  for (const body of [
    null,
    [],
    {},
    { slug: 'other' },
    { isDefault: true },
    { toolPolicy: { allow: null, deny: [] } },
    { workspaceId: 'other' },
    { name: '新名字', extra: 1 },
    { name: '' },
    { emoji: '' },
    { theme: '' },
    { enabled: 'false' },
    { sortOrder: 1001 },
    { identity: 1 },
  ]) {
    assert.equal(validateAgentPatch(body), null, `应拒绝：${JSON.stringify(body)}`);
  }
});
