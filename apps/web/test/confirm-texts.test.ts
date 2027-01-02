import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  CONFIRM_CANCEL_LABEL,
  clearInboxConfirm,
  deleteConversationConfirm,
  deleteInboxBulkConfirm,
  deleteInboxItemConfirm,
  deleteKnowledgePageConfirm,
  deleteMcpServerConfirm,
  deleteMemoryDocumentConfirm,
  deleteMemoryEntryConfirm,
  deleteScheduledTaskConfirm,
  deleteSkillConfirm,
  disableAgentConfirm,
  importMemoryConfirm,
  importSkillsConfirm,
} from '../src/lib/confirm-texts';

test('确认对话框统一取消文案与删除会话目标文案（风格设计）', () => {
  assert.equal(CONFIRM_CANCEL_LABEL, '取消');
  assert.deepEqual(deleteConversationConfirm(), {
    title: '删除这个会话？',
    body: '聊天记录会一起删掉，删了就找不回来。',
    confirmLabel: '删除会话',
    danger: true,
  });
});

test('收件箱三处确认：标题带数量、正文说清不可恢复、主按钮为危险操作', () => {
  assert.deepEqual(deleteInboxItemConfirm(), {
    title: '删除这条收件箱内容？',
    body: '删了就找不回来了。',
    confirmLabel: '删除',
    danger: true,
  });
  assert.equal(deleteInboxBulkConfirm(3).title, '删除选中的 3 条收件箱内容？');
  assert.equal(deleteInboxBulkConfirm(3).confirmLabel, '删除');
  assert.deepEqual(clearInboxConfirm(), {
    title: '清空收件箱？',
    body: '所有内容删了就找不回来了。',
    confirmLabel: '清空收件箱',
    danger: true,
  });
});

test('记忆管理四处确认：标题带对象名，导入区分普通与覆盖', () => {
  assert.equal(deleteMemoryEntryConfirm().title, '删除这条记忆？');
  assert.equal(deleteMemoryDocumentConfirm('周报模板').title, '删除记忆文档「周报模板」？');
  assert.equal(deleteKnowledgePageConfirm('读书笔记').title, '删除知识页「读书笔记」？');
  const normal = importMemoryConfirm('/data/workspace', false);
  assert.equal(normal.title, '从 /data/workspace 导入记忆？');
  assert.equal(normal.confirmLabel, '导入');
  assert.equal(normal.danger, false);
  assert.ok(normal.body.includes('会跳过'));
  const overwrite = importMemoryConfirm('/data/workspace', true);
  assert.equal(overwrite.title, '从 /data/workspace 覆盖导入记忆？');
  assert.equal(overwrite.confirmLabel, '覆盖导入');
  assert.equal(overwrite.danger, true);
  assert.ok(overwrite.body.includes('每日日记仍只增不改'));
});

test('平台管理五处确认：停用为非危险，删除与覆盖导入为危险', () => {
  const disable = disableAgentConfirm('写作助手');
  assert.equal(disable.title, '停用「写作助手」？');
  assert.equal(disable.confirmLabel, '停用');
  assert.equal(disable.danger, false);
  assert.ok(disable.body.includes('历史会话和记忆都会保留'));

  assert.equal(deleteSkillConfirm('浏览器技能').title, '删除技能「浏览器技能」？');
  const skillsImport = importSkillsConfirm('/data/skills', false);
  assert.equal(skillsImport.title, '从 /data/skills 导入技能？');
  assert.equal(skillsImport.confirmLabel, '导入');
  assert.equal(skillsImport.danger, false);
  const skillsOverwrite = importSkillsConfirm('/data/skills', true);
  assert.equal(skillsOverwrite.confirmLabel, '覆盖导入');
  assert.equal(skillsOverwrite.danger, true);

  const mcp = deleteMcpServerConfirm('browsermcp');
  assert.equal(mcp.title, '删除 MCP 服务「browsermcp」？');
  assert.ok(mcp.body.includes('外部工具'));
  assert.equal(mcp.danger, true);

  const task = deleteScheduledTaskConfirm('每日简报');
  assert.equal(task.title, '删除定时任务「每日简报」？');
  assert.ok(task.body.includes('收件箱'));
  assert.equal(task.danger, true);
});

test('全部确认文案：标题以问号结尾、正文非空、确认按钮为动词且不含「确定」', () => {
  const all = [
    deleteConversationConfirm(),
    deleteInboxItemConfirm(),
    deleteInboxBulkConfirm(1),
    clearInboxConfirm(),
    deleteMemoryEntryConfirm(),
    deleteMemoryDocumentConfirm('x'),
    deleteKnowledgePageConfirm('y'),
    importMemoryConfirm('/d', false),
    importMemoryConfirm('/d', true),
    disableAgentConfirm('a'),
    deleteSkillConfirm('s'),
    importSkillsConfirm('/d', false),
    importSkillsConfirm('/d', true),
    deleteMcpServerConfirm('m'),
    deleteScheduledTaskConfirm('t'),
  ];
  for (const copy of all) {
    assert.ok(copy.title.endsWith('？'), copy.title);
    assert.ok(copy.body.length > 0, copy.title);
    assert.ok(copy.confirmLabel.length > 0 && copy.confirmLabel !== '确定', copy.title);
  }
});
