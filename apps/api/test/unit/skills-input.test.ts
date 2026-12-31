import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  validateSkillAttachments,
  validateSkillContent,
  validateSkillDescription,
  validateSkillEnabled,
  validateSkillEnabledQuery,
  validateSkillName,
  validateSkillQuery,
  validateSkillSlug,
  validateSkillSourceKey,
} from '../../src/skills/skills-input';

test('技能 slug：小写字母数字与连字符，1–64 字符且以字母或数字开头', () => {
  assert.equal(validateSkillSlug('a'), 'a');
  assert.equal(validateSkillSlug('  my-skill-2  '), 'my-skill-2');
  assert.equal(validateSkillSlug('a'.repeat(64)), 'a'.repeat(64));
  assert.equal(validateSkillSlug('a'.repeat(65)), null);
  for (const raw of ['', '   ', 'My-Skill', '-skill', '_skill', 'skill_a', '技能', 'a b', 'a/b', 123, null, undefined]) {
    assert.equal(validateSkillSlug(raw), null, `应拒绝：${String(raw)}`);
  }
});

test('技能名称与描述：去首尾空白，名称拒绝控制字符，描述允许换行', () => {
  assert.equal(validateSkillName('  恋爱话术  '), '恋爱话术');
  assert.equal(validateSkillName('a'.repeat(120)), 'a'.repeat(120));
  assert.equal(validateSkillName('a'.repeat(121)), null);
  assert.equal(validateSkillName('带\n换行'), null);
  assert.equal(validateSkillName('带\u0007响铃'), null);
  assert.equal(validateSkillName(''), null);
  assert.equal(validateSkillName(42), null);

  assert.equal(validateSkillDescription('第一行\n第二行\t缩进'), '第一行\n第二行\t缩进');
  assert.equal(validateSkillDescription('a'.repeat(2000)), 'a'.repeat(2000));
  assert.equal(validateSkillDescription('a'.repeat(2001)), null);
  assert.equal(validateSkillDescription('含\u0000空字符'), null);
  assert.equal(validateSkillDescription('   '), null);
});

test('技能正文：允许换行与制表，拒绝其他控制字符，上限 200000 字符', () => {
  assert.equal(validateSkillContent('## 标题\n\n正文\n\t缩进'), '## 标题\n\n正文\n\t缩进');
  assert.equal(validateSkillContent('a'.repeat(200000)), 'a'.repeat(200000));
  assert.equal(validateSkillContent('a'.repeat(200001)), null);
  assert.equal(validateSkillContent('含\u0001控制字符'), null);
  assert.equal(validateSkillContent('   \n  '), null);
});

test('附件清单：相对路径、去重、单条与总数上限、拒绝绝对路径与 ..', () => {
  assert.deepEqual(validateSkillAttachments([]), []);
  assert.deepEqual(validateSkillAttachments(['references/a.md', ' references/a.md ', 'scripts/run.sh']), [
    'references/a.md',
    'scripts/run.sh',
  ]);
  for (const bad of [
    'not-an-array',
    [123],
    [''],
    ['   '],
    ['/etc/passwd'],
    ['a\\b.md'],
    ['../secret.md'],
    ['a/../b.md'],
    ['a//b.md'],
    ['a\u0000b'],
    ['a'.repeat(201)],
  ]) {
    assert.equal(validateSkillAttachments(bad), null, `应拒绝：${JSON.stringify(bad)}`);
  }
  const max = Array.from({ length: 200 }, (_, i) => `file-${i}.md`);
  assert.equal(validateSkillAttachments(max)?.length, 200);
  assert.equal(validateSkillAttachments([...max, 'extra.md']), null);
});

test('启用状态、查询过滤与 sourceKey 校验', () => {
  assert.equal(validateSkillEnabled(true), true);
  assert.equal(validateSkillEnabled(false), false);
  assert.equal(validateSkillEnabled('true'), null);
  assert.equal(validateSkillEnabledQuery('true'), true);
  assert.equal(validateSkillEnabledQuery('false'), false);
  assert.equal(validateSkillEnabledQuery('1'), null);
  assert.equal(validateSkillEnabledQuery(true), null);

  assert.equal(validateSkillQuery(undefined), undefined);
  assert.equal(validateSkillQuery(''), undefined);
  assert.equal(validateSkillQuery('  恋爱  '), '恋爱');
  assert.equal(validateSkillQuery('a'.repeat(100)), 'a'.repeat(100));
  assert.equal(validateSkillQuery('a'.repeat(101)), null);
  assert.equal(validateSkillQuery('含\u0007响铃'), null);
  assert.equal(validateSkillQuery(123), null);

  assert.equal(validateSkillSourceKey('import:openclaw:skills/demo/SKILL.md'), 'import:openclaw:skills/demo/SKILL.md');
  assert.equal(validateSkillSourceKey(''), null);
  assert.equal(validateSkillSourceKey('a'.repeat(201)), null);
  assert.equal(validateSkillSourceKey('带\n换行'), null);
});
