import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  shanghaiDateString,
  shanghaiTimeString,
  validateConfidence,
  validateDailyNoteContent,
  validateDailyNoteDate,
  validateKnowledgePageBody,
  validateKnowledgePageSourceIds,
  validateKnowledgePageStatus,
  validateKnowledgePageTags,
  validateKnowledgePageTitle,
  validateKnowledgePageToolBody,
  validateKnowledgePageType,
  validateMemoryDocumentContent,
  validateMemoryDocumentKind,
  validateMemoryDocumentTitle,
  validateMemoryEntryContent,
  validateMemoryEntryKind,
  validateMemoryEntryStatus,
  validateMemoryPrivacyTier,
  validateMemoryQuery,
  validateMemoryTags,
  validateSourceKey,
  validateUserProfileContent,
} from '../../src/memory/memory-input';

test('记忆条目内容：去空白 1–1000 字符，允许换行，拒绝 NUL 等控制字符', () => {
  assert.equal(validateMemoryEntryContent('  喜欢喝咖啡  '), '喜欢喝咖啡');
  assert.equal(validateMemoryEntryContent('第一行\n第二行'), '第一行\n第二行');
  assert.equal(validateMemoryEntryContent(''), null);
  assert.equal(validateMemoryEntryContent('   '), null);
  assert.equal(validateMemoryEntryContent(123), null);
  assert.equal(validateMemoryEntryContent('a'.repeat(1001)), null);
  assert.equal(validateMemoryEntryContent('a'.repeat(1000)), 'a'.repeat(1000));
  assert.equal(validateMemoryEntryContent('含\u0000字符'), null);
  assert.equal(validateMemoryEntryContent('含\u0007响铃'), null);
});

test('记忆文档标题/正文/来源键与日记内容边界', () => {
  assert.equal(validateMemoryDocumentTitle('  长期记忆  '), '长期记忆');
  assert.equal(validateMemoryDocumentTitle('a'.repeat(121)), null);
  assert.equal(validateMemoryDocumentTitle('含\n换行'), null);
  assert.equal(validateMemoryDocumentContent('a'.repeat(20000)), 'a'.repeat(20000));
  assert.equal(validateMemoryDocumentContent('a'.repeat(20001)), null);
  assert.equal(validateMemoryDocumentContent('   '), null);
  assert.equal(validateSourceKey('workspace/MEMORY.md'), 'workspace/MEMORY.md');
  assert.equal(validateSourceKey(''), null);
  assert.equal(validateSourceKey('a'.repeat(201)), null);
  assert.equal(validateDailyNoteContent('  今天的事  '), '今天的事');
  assert.equal(validateDailyNoteContent('a'.repeat(2001)), null);
  assert.equal(validateDailyNoteContent('\n\t'), null);
});

test('枚举校验：kind/status/privacyTier/documentKind 只接受白名单值', () => {
  assert.equal(validateMemoryEntryKind('fact'), 'fact');
  assert.equal(validateMemoryEntryKind('preference'), 'preference');
  assert.equal(validateMemoryEntryKind('lesson'), 'lesson');
  assert.equal(validateMemoryEntryKind('decision'), 'decision');
  assert.equal(validateMemoryEntryKind('other'), null);
  assert.equal(validateMemoryEntryKind(1), null);

  assert.equal(validateMemoryEntryStatus('active'), 'active');
  assert.equal(validateMemoryEntryStatus('archived'), 'archived');
  assert.equal(validateMemoryEntryStatus('superseded'), 'superseded');
  assert.equal(validateMemoryEntryStatus('deleted'), null);

  assert.equal(validateMemoryPrivacyTier('private'), 'private');
  assert.equal(validateMemoryPrivacyTier('shared'), 'shared');
  assert.equal(validateMemoryPrivacyTier('public'), null);

  assert.equal(validateMemoryDocumentKind('memory'), 'memory');
  assert.equal(validateMemoryDocumentKind('shared'), 'shared');
  assert.equal(validateMemoryDocumentKind('profile'), null);
});

test('标签只接受 8 类主题，去重；非数组或含非法项返回 null', () => {
  assert.deepEqual(validateMemoryTags(['生活', '工作', '生活']), ['生活', '工作']);
  assert.deepEqual(validateMemoryTags([]), []);
  assert.equal(validateMemoryTags(['生活', '不存在']), null);
  assert.equal(validateMemoryTags('生活'), null);
  assert.equal(validateMemoryTags([1]), null);
});

test('置信度为 0–1 的有限数字', () => {
  assert.equal(validateConfidence(0), 0);
  assert.equal(validateConfidence(1), 1);
  assert.equal(validateConfidence(0.75), 0.75);
  assert.equal(validateConfidence(1.01), null);
  assert.equal(validateConfidence(-0.1), null);
  assert.equal(validateConfidence(Number.NaN), null);
  assert.equal(validateConfidence('0.5'), null);
});

test('检索关键词：缺省或空串视为未提供，非法返回 null', () => {
  assert.equal(validateMemoryQuery(undefined), undefined);
  assert.equal(validateMemoryQuery('   '), undefined);
  assert.equal(validateMemoryQuery('咖啡'), '咖啡');
  assert.equal(validateMemoryQuery('a'.repeat(101)), null);
  assert.equal(validateMemoryQuery(123), null);
  assert.equal(validateMemoryQuery('含\u0007控制'), null);
});

test('日记日期必须是真实存在的 YYYY-MM-DD', () => {
  assert.equal(validateDailyNoteDate('2026-12-30'), '2026-12-30');
  assert.equal(validateDailyNoteDate('2024-02-29'), '2024-02-29');
  assert.equal(validateDailyNoteDate('2026-02-30'), null);
  assert.equal(validateDailyNoteDate('2025-02-29'), null);
  assert.equal(validateDailyNoteDate('2026-13-01'), null);
  assert.equal(validateDailyNoteDate('2026-1-1'), null);
  assert.equal(validateDailyNoteDate('2026-12-30T00:00:00Z'), null);
  assert.equal(validateDailyNoteDate(20261230), null);
});

test('知识库页面校验：类型/状态白名单、标题与正文边界、标签与来源去重上限', () => {
  for (const value of ['source', 'entity', 'concept', 'synthesis', 'report']) {
    assert.equal(validateKnowledgePageType(value), value);
  }
  assert.equal(validateKnowledgePageType('note'), null);
  assert.equal(validateKnowledgePageStatus('active'), 'active');
  assert.equal(validateKnowledgePageStatus('draft'), 'draft');
  assert.equal(validateKnowledgePageStatus('archived'), 'archived');
  assert.equal(validateKnowledgePageStatus('deleted'), null);

  assert.equal(validateKnowledgePageTitle('  概念页  '), '概念页');
  assert.equal(validateKnowledgePageTitle('a'.repeat(200)), 'a'.repeat(200));
  assert.equal(validateKnowledgePageTitle('a'.repeat(201)), null);
  assert.equal(validateKnowledgePageTitle('含\n换行'), null);
  assert.equal(validateKnowledgePageBody('  正文\n第二行  '), '正文\n第二行');
  assert.equal(validateKnowledgePageBody('a'.repeat(500000)), 'a'.repeat(500000));
  assert.equal(validateKnowledgePageBody('a'.repeat(500001)), null);
  assert.equal(validateKnowledgePageBody('含\u0000字符'), null);

  assert.deepEqual(validateKnowledgePageTags([' 资料 ', '笔记', '资料']), ['资料', '笔记']);
  assert.deepEqual(validateKnowledgePageTags([]), []);
  assert.equal(validateKnowledgePageTags('资料'), null);
  assert.equal(validateKnowledgePageTags(['a'.repeat(33)]), null);
  assert.equal(validateKnowledgePageTags(['含\u0007控制']), null);
  assert.equal(validateKnowledgePageTags(Array.from({ length: 33 }, (_, index) => `t${index}`)), null);

  assert.deepEqual(validateKnowledgePageSourceIds([' source.a ', 'source.a', 'source.b']), ['source.a', 'source.b']);
  assert.equal(validateKnowledgePageSourceIds('source.a'), null);
  assert.equal(validateKnowledgePageSourceIds(['a'.repeat(201)]), null);
  assert.equal(validateKnowledgePageSourceIds(Array.from({ length: 101 }, (_, index) => `s${index}`)), null);
});

test('Asia/Shanghai 日期与时间：UTC+8，跨日边界正确', () => {
  assert.equal(shanghaiDateString(new Date('2026-12-30T15:59:59Z')), '2026-12-30');
  assert.equal(shanghaiDateString(new Date('2026-12-30T16:00:00Z')), '2026-12-31');
  assert.equal(shanghaiTimeString(new Date('2026-12-30T01:05:00Z')), '09:05');
  assert.equal(shanghaiTimeString(new Date('2026-12-30T16:30:00Z')), '00:30');
});

test('用户画像与工具知识页正文校验（D-062）：画像允许空串清空、允许换行与制表、拒绝其他控制字符', () => {
  assert.equal(validateUserProfileContent(''), '');
  assert.equal(validateUserProfileContent('   \n\t '), '');
  assert.equal(validateUserProfileContent('  叫我阿言\n\t喜欢手冲  '), '叫我阿言\n\t喜欢手冲');
  assert.equal(validateUserProfileContent('a'.repeat(20000)), 'a'.repeat(20000));
  assert.equal(validateUserProfileContent('a'.repeat(20001)), null);
  assert.equal(validateUserProfileContent(123), null);
  assert.equal(validateUserProfileContent(undefined), null);
  assert.equal(validateUserProfileContent(null), null);
  assert.equal(validateUserProfileContent('含\u0000字符'), null);
  assert.equal(validateUserProfileContent('含\u0007响铃'), null);

  assert.equal(validateKnowledgePageToolBody('  正文\n第二行  '), '正文\n第二行');
  assert.equal(validateKnowledgePageToolBody('a'.repeat(20000)), 'a'.repeat(20000));
  assert.equal(validateKnowledgePageToolBody('a'.repeat(20001)), null);
  assert.equal(validateKnowledgePageToolBody('   '), null);
  assert.equal(validateKnowledgePageToolBody(123), null);
  assert.equal(validateKnowledgePageToolBody('含\u0000字符'), null);
});
