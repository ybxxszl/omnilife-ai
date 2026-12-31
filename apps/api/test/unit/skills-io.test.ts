import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  buildSkillImportPlan,
  buildSkillSourceKey,
  normalizeSkillAttachments,
  parseSkillFile,
  SkillExistingState,
  SkillImportReportItem,
  SkillSourceFile,
} from '../../src/skills/skills-io';

function skillMd(fields: string[], body = '## 用法\n\n按步骤执行。'): string {
  return ['---', ...fields, '---', '', body].join('\n');
}

function sourceFile(overrides: Partial<SkillSourceFile> & { relPath: string }): SkillSourceFile {
  const parts = overrides.relPath.split('/');
  return {
    content: skillMd(['name: 示例技能', 'description: 示例描述']),
    agentId: null,
    rootDirName: parts.length >= 2 ? parts[parts.length - 2] : 'demo',
    attachments: [],
    ...overrides,
  };
}

function emptyExisting(): SkillExistingState {
  return { sourceKeys: new Set<string>(), scopedSlugs: new Set<string>() };
}

test('parseSkillFile：解析 frontmatter 的 name/description 与正文，slug 优先取 frontmatter 再取目录名', () => {
  const parsed = parseSkillFile(
    skillMd(['name: "  情圣  "', 'description: 中文恋爱私教', 'slug: qingsheng-skill', 'version: 1.0']),
    'fallback-dir',
  );
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.equal(parsed.slug, 'qingsheng-skill');
    assert.equal(parsed.name, '情圣');
    assert.equal(parsed.description, '中文恋爱私教');
    assert.equal(parsed.content, '## 用法\n\n按步骤执行。');
  }

  const fromDir = parseSkillFile(skillMd(['name: 示例', 'description: 描述']), 'code-reviewer');
  assert.equal(fromDir.ok, true);
  if (fromDir.ok) assert.equal(fromDir.slug, 'code-reviewer');

  // 多行折叠描述（缩进续行）拼接为一行
  const folded = parseSkillFile(
    ['---', 'name: 代码审查', 'description:', '  Use this skill to review code', '  and suggest fixes.', '---', '', '正文'].join('\n'),
    'code-reviewer',
  );
  assert.equal(folded.ok, true);
  if (folded.ok) assert.equal(folded.description, 'Use this skill to review code and suggest fixes.');
});

test('parseSkillFile：缺 frontmatter / name / description / 空正文与非法字段返回对应原因', () => {
  assert.deepEqual(parseSkillFile('# 没有 frontmatter', 'demo'), { ok: false, reason: 'NO_FRONTMATTER' });
  assert.deepEqual(parseSkillFile('---\nname: x\n---\n\n正文', 'demo'), {
    ok: false,
    reason: 'MISSING_DESCRIPTION',
  });
  assert.deepEqual(parseSkillFile('---\ndescription: y\n---\n\n正文', 'demo'), {
    ok: false,
    reason: 'MISSING_NAME',
  });
  assert.deepEqual(parseSkillFile('---\nname: x\ndescription: y\n---\n\n   ', 'demo'), {
    ok: false,
    reason: 'EMPTY_BODY',
  });
  const badSlug = parseSkillFile(skillMd(['name: x', 'description: y']), 'Bad_Slug');
  assert.equal(badSlug.ok, false);
  if (!badSlug.ok) assert.equal(badSlug.reason, 'INVALID_SLUG');

  const badName = parseSkillFile(skillMd([`name: ${'a'.repeat(121)}`, 'description: y']), 'demo');
  assert.equal(badName.ok, false);
  if (!badName.ok) assert.equal(badName.reason, 'INVALID_NAME');

  const badDesc = parseSkillFile(skillMd([`description: "${'a'.repeat(2001)}"`, 'name: x']), 'demo');
  assert.equal(badDesc.ok, false);
  if (!badDesc.ok) assert.equal(badDesc.reason, 'INVALID_DESCRIPTION');

  const badContent = parseSkillFile(skillMd(['name: x', 'description: y'], 'a'.repeat(200001)), 'demo');
  assert.equal(badContent.ok, false);
  if (!badContent.ok) assert.equal(badContent.reason, 'INVALID_CONTENT');
});

test('normalizeSkillAttachments：去重、过滤非法路径、超过 200 项截断并标记', () => {
  assert.deepEqual(
    normalizeSkillAttachments(['references/a.md', ' references/a.md ', '../secret', '/abs', 'a\\b', '', 'scripts/run.sh']),
    { attachments: ['references/a.md', 'scripts/run.sh'], truncated: false },
  );
  const many = Array.from({ length: 205 }, (_, i) => `files/f-${i}.md`);
  const result = normalizeSkillAttachments(many);
  assert.equal(result.attachments.length, 200);
  assert.equal(result.truncated, true);
});

test('buildSkillImportPlan：按范围生成计划与报告，sourceKey 为 import:openclaw:<路径>', () => {
  const files: SkillSourceFile[] = [
    sourceFile({
      relPath: 'skills/global-skill/SKILL.md',
      rootDirName: 'global-skill',
      content: skillMd(['name: 全局技能', 'description: 全局描述']),
      attachments: ['references/a.md', 'references/b.md'],
    }),
    sourceFile({
      relPath: 'workspace-lover/skills/qingsheng-skill/skill/SKILL.md',
      rootDirName: 'qingsheng-skill',
      agentId: 'agent-lover',
      agentSlug: 'lover',
      content: skillMd(['name: qingsheng', 'description: 恋爱私教']),
      attachments: ['skill/展示面.md'],
    }),
    sourceFile({
      relPath: 'agents/lover/agent/workshop-skills/romance-chat-coaching/SKILL.md',
      rootDirName: 'romance-chat-coaching',
      agentId: 'agent-lover',
      agentSlug: 'lover',
    }),
  ];
  const preItems: SkillImportReportItem[] = [
    { type: 'ignored', action: 'ignore', source: 'workspace-opencode', reason: 'UNKNOWN_AGENT' },
  ];
  const plan = buildSkillImportPlan({ files, preItems, existing: emptyExisting() }, { dryRun: true });
  assert.equal(plan.skills.length, 3);
  assert.equal(plan.report.dryRun, true);
  assert.deepEqual(plan.report.summary, {
    sourceFiles: 3,
    skillsCreated: 3,
    skillsUpdated: 0,
    skillsSkipped: 0,
    ignored: 1,
    errors: 0,
  });
  assert.equal(plan.report.itemsTruncated, false);
  const bySlug = new Map(plan.skills.map((item) => [item.slug, item]));
  const globalSkill = bySlug.get('global-skill');
  assert.ok(globalSkill);
  assert.equal(globalSkill.sourceKey, 'import:openclaw:skills/global-skill/SKILL.md');
  assert.equal(globalSkill.sourceKey, buildSkillSourceKey('skills/global-skill/SKILL.md'));
  assert.equal(globalSkill.agentId, null);
  assert.deepEqual(globalSkill.attachments, ['references/a.md', 'references/b.md']);
  const nested = bySlug.get('qingsheng-skill');
  assert.ok(nested);
  assert.equal(nested.agentId, 'agent-lover');
  assert.deepEqual(nested.attachments, ['skill/展示面.md']);
  const workshop = bySlug.get('romance-chat-coaching');
  assert.ok(workshop);
  assert.equal(workshop.agentId, 'agent-lover');
});

test('buildSkillImportPlan：已有 sourceKey 跳过不覆盖；同范围 slug 冲突跳过并注明 SLUG_CONFLICT', () => {
  const existing = emptyExisting();
  existing.sourceKeys.add('import:openclaw:skills/imported/SKILL.md');
  existing.scopedSlugs.add('|taken');
  existing.scopedSlugs.add('agent-lover|agent-taken');
  const files: SkillSourceFile[] = [
    sourceFile({ relPath: 'skills/imported/SKILL.md', rootDirName: 'imported' }),
    sourceFile({ relPath: 'skills/taken/SKILL.md', rootDirName: 'taken' }),
    sourceFile({ relPath: 'skills/free/SKILL.md', rootDirName: 'free' }),
    sourceFile({ relPath: 'skills/dup-a/SKILL.md', rootDirName: 'dup-a', content: skillMd(['name: A', 'description: d', 'slug: same-slug']) }),
    sourceFile({ relPath: 'skills/dup-b/SKILL.md', rootDirName: 'dup-b', content: skillMd(['name: B', 'description: d', 'slug: same-slug']) }),
    sourceFile({
      relPath: 'workspace-lover/skills/agent-taken/SKILL.md',
      rootDirName: 'agent-taken',
      agentId: 'agent-lover',
    }),
    sourceFile({
      relPath: 'workspace-lover/skills/taken/SKILL.md',
      rootDirName: 'taken',
      agentId: 'agent-lover',
      content: skillMd(['name: 助手级同名', 'description: d']),
    }),
    sourceFile({ relPath: 'skills/broken/SKILL.md', rootDirName: 'broken', content: '# 无 frontmatter' }),
  ];
  const plan = buildSkillImportPlan({ files, preItems: [], existing }, { dryRun: false });
  assert.deepEqual(
    plan.skills.map((item) => item.slug),
    ['same-slug', 'free', 'taken'],
  );
  assert.equal(plan.skills.find((item) => item.slug === 'taken')?.agentId, 'agent-lover');

  const bySource = new Map(plan.report.items.map((item) => [item.source, item]));
  assert.equal(bySource.get('skills/imported/SKILL.md')?.action, 'skip');
  assert.equal(bySource.get('skills/imported/SKILL.md')?.reason, 'EXISTING');
  assert.equal(bySource.get('skills/taken/SKILL.md')?.reason, 'SLUG_CONFLICT');
  assert.equal(bySource.get('skills/dup-b/SKILL.md')?.reason, 'SLUG_CONFLICT');
  assert.equal(bySource.get('workspace-lover/skills/agent-taken/SKILL.md')?.reason, 'SLUG_CONFLICT');
  assert.equal(bySource.get('skills/broken/SKILL.md')?.action, 'ignore');
  assert.equal(bySource.get('skills/broken/SKILL.md')?.reason, 'NO_FRONTMATTER');

  assert.deepEqual(plan.report.summary, {
    sourceFiles: 8,
    skillsCreated: 3,
    skillsUpdated: 0,
    skillsSkipped: 4,
    ignored: 1,
    errors: 0,
  });
  assert.equal(plan.report.dryRun, false);
});

test('buildSkillImportPlan：overwrite=true 时同 sourceKey 覆盖更新内容字段并保留 slug/agentId/enabled（计划层），缺 id 仍跳过', () => {
  const existing: SkillExistingState = {
    sourceKeys: new Set(['import:openclaw:skills/imported/SKILL.md']),
    scopedSlugs: new Set(['|imported', '|taken']),
    skillIdBySourceKey: { 'import:openclaw:skills/imported/SKILL.md': 'skill-1' },
  };
  const files: SkillSourceFile[] = [
    sourceFile({
      relPath: 'skills/imported/SKILL.md',
      rootDirName: 'imported',
      content: skillMd(['name: 新名称', 'description: 新描述', 'slug: changed-slug'], '## 新正文\n\n更新后的步骤。'),
      attachments: ['references/new.md'],
    }),
    sourceFile({ relPath: 'skills/taken/SKILL.md', rootDirName: 'taken' }),
    sourceFile({ relPath: 'skills/fresh/SKILL.md', rootDirName: 'fresh' }),
  ];
  const plan = buildSkillImportPlan({ files, preItems: [], existing }, { dryRun: true, overwrite: true });
  assert.equal(plan.skillsToUpdate.length, 1);
  assert.deepEqual(plan.skillsToUpdate[0], {
    id: 'skill-1',
    name: '新名称',
    description: '新描述',
    content: '## 新正文\n\n更新后的步骤。',
    attachments: ['references/new.md'],
  });
  assert.deepEqual(
    plan.skills.map((item) => item.slug),
    ['fresh'],
  );
  const bySource = new Map(plan.report.items.map((item) => [item.source, item]));
  assert.equal(bySource.get('skills/imported/SKILL.md')?.action, 'update');
  assert.equal(bySource.get('skills/imported/SKILL.md')?.target, 'Skill:import:openclaw:skills/imported/SKILL.md');
  assert.equal(bySource.get('skills/taken/SKILL.md')?.reason, 'SLUG_CONFLICT');
  assert.equal(bySource.get('skills/fresh/SKILL.md')?.action, 'create');
  assert.deepEqual(plan.report.summary, {
    sourceFiles: 3,
    skillsCreated: 1,
    skillsUpdated: 1,
    skillsSkipped: 1,
    ignored: 0,
    errors: 0,
  });

  // overwrite=true 但已有 sourceKey 缺少 id：跳过覆盖，不生成创建计划
  const missingId: SkillExistingState = {
    sourceKeys: new Set(['import:openclaw:skills/imported/SKILL.md']),
    scopedSlugs: new Set(['|imported']),
  };
  const fallback = buildSkillImportPlan(
    { files: [files[0]], preItems: [], existing: missingId },
    { dryRun: false, overwrite: true },
  );
  assert.equal(fallback.skills.length, 0);
  assert.equal(fallback.skillsToUpdate.length, 0);
  assert.equal(fallback.report.items[0].action, 'skip');
  assert.equal(fallback.report.items[0].reason, 'EXISTING');
  assert.equal(fallback.report.summary.skillsSkipped, 1);
  assert.equal(fallback.report.summary.skillsUpdated, 0);
});
