import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  buildSkillsSection,
  rankSkills,
  SKILL_DIRECTORY_DESC_MAX,
  SKILL_BODY_MAX_CHARS,
  SKILLS_DIRECTORY_ONLY_NOTE,
  SKILLS_READ_SKILL_HINT,
  SKILLS_SECTION_NOTE,
  SKILLS_SECTION_TITLE,
  SkillCandidate,
} from '../../src/skills/skills-retrieval';

function skill(overrides: Partial<SkillCandidate> & { slug: string }): SkillCandidate {
  return {
    id: overrides.id ?? `id-${overrides.slug}`,
    agentId: overrides.agentId ?? null,
    slug: overrides.slug,
    name: overrides.name ?? `技能 ${overrides.slug}`,
    description: overrides.description ?? `描述 ${overrides.slug}`,
    content: overrides.content ?? `# ${overrides.slug} 正文`,
  };
}

test('rankSkills：仅返回命中技能，命中多者优先，同分按 slug 升序，最多 3 个', () => {
  const skills = [
    skill({ slug: 'beta', name: '恋爱话术', description: '教你回复消息' }),
    skill({ slug: 'alpha', name: '恋爱诊断', description: '分析聊天记录与回复策略' }),
    skill({ slug: 'gamma', name: '文档处理', description: 'docx 与 pdf 转换' }),
    skill({ slug: 'delta', name: '命理占卜', description: '八字排盘与运势' }),
  ];
  assert.deepEqual(rankSkills(skills, []), []);
  assert.deepEqual(rankSkills(skills, ['不存在的词']), []);

  const matched = rankSkills(skills, ['恋爱', '回复']);
  assert.deepEqual(
    matched.map((item) => item.slug),
    ['alpha', 'beta'],
  );
  // 同分按 slug 升序，最多 3 个
  const all = [
    skill({ slug: 'd', name: 'x', description: '关键词' }),
    skill({ slug: 'c', name: 'x', description: '关键词' }),
    skill({ slug: 'b', name: 'x', description: '关键词' }),
    skill({ slug: 'a', name: 'x', description: '关键词' }),
  ];
  assert.deepEqual(
    rankSkills(all, ['关键词']).map((item) => item.slug),
    ['a', 'b', 'c'],
  );
  assert.deepEqual(
    rankSkills(all, ['关键词'], 2).map((item) => item.slug),
    ['a', 'b'],
  );
});

test('buildSkillsSection：预算为 0、无技能或预算放不下标题说明时返回空串', () => {
  const skills = [skill({ slug: 'alpha' })];
  assert.equal(buildSkillsSection({ skills, query: 'alpha', budgetChars: 0 }), '');
  assert.equal(buildSkillsSection({ skills, query: 'alpha', budgetChars: -10 }), '');
  assert.equal(buildSkillsSection({ skills: [], query: 'alpha', budgetChars: 8000 }), '');
  assert.equal(buildSkillsSection({ skills, query: 'alpha', budgetChars: 10 }), '');
});

test('buildSkillsSection：目录按 slug 排序并截断描述；无关键词命中只注入目录与说明', () => {
  const longDescription = `很长的描述 ${'内容'.repeat(200)}`;
  const section = buildSkillsSection({
    skills: [
      skill({ slug: 'zeta', name: 'zeta 技能', description: '最后' }),
      skill({ slug: 'alpha', name: 'alpha 技能', description: longDescription }),
    ],
    query: '完全无关的问题',
    budgetChars: 8000,
  });
  assert.ok(section.startsWith(`${SKILLS_SECTION_TITLE}\n\n${SKILLS_SECTION_NOTE}`));
  assert.ok(section.includes('## 技能目录'));
  const alphaIndex = section.indexOf('- alpha 技能：');
  const zetaIndex = section.indexOf('- zeta 技能：最后');
  assert.ok(alphaIndex > 0 && zetaIndex > alphaIndex);
  const firstLine = section.split('\n').find((line) => line.startsWith('- alpha 技能：')) ?? '';
  const description = firstLine.slice('- alpha 技能：'.length);
  assert.equal(description.length, SKILL_DIRECTORY_DESC_MAX);
  assert.ok(description.endsWith('…'));
  assert.equal(section.includes('## 技能 ·'), false);
  assert.equal(section.includes('[技能 ·'), false);
});

test('buildSkillsSection：命中关键词的技能加载正文并带标注，正文超长截断到 3000 字符', () => {
  const longContent = '正'.repeat(SKILL_BODY_MAX_CHARS + 500);
  const section = buildSkillsSection({
    skills: [
      skill({ slug: 'qingsheng', name: '情圣', description: '恋爱话术与聊天分析', content: '情圣正文内容' }),
      skill({ slug: 'docx', name: '文档', description: '处理 docx 文档', content: '文档正文' }),
      skill({ slug: 'long', name: '长技能', description: '恋爱长文', content: longContent }),
    ],
    query: '帮我分析这段恋爱聊天',
    budgetChars: 8000,
  });
  assert.ok(section.includes('## 技能 · 情圣\n[技能 · 情圣] 情圣正文内容'));
  assert.ok(section.includes('## 技能 · 长技能\n[技能 · 长技能] '));
  const longBlockStart = section.indexOf('[技能 · 长技能] ');
  const longBody = section.slice(longBlockStart + '[技能 · 长技能] '.length);
  assert.ok(longBody.length <= SKILL_BODY_MAX_CHARS);
  assert.ok(longBody.endsWith('…'));
  assert.equal(section.includes('## 技能 · 文档'), false);
  assert.ok(section.length <= 8000);
});

test('buildSkillsSection：小预算时目录截断并注明其余技能数，正文按剩余预算截断且总长不超预算', () => {
  const skills = Array.from({ length: 20 }, (_, i) =>
    skill({
      slug: `skill-${String(i).padStart(2, '0')}`,
      name: `技能${i}`,
      description: `描述${i} ${'很长'.repeat(30)}`,
      content: '正文内容'.repeat(100),
    }),
  );
  for (const budget of [180, 300, 600, 1200]) {
    const section = buildSkillsSection({ skills, query: '技能', budgetChars: budget });
    assert.ok(section.length <= budget, `预算 ${budget} 超出：${section.length}`);
    if (section.length > 0) {
      assert.ok(section.includes('（其余 '));
      assert.ok(section.includes('个技能未列出）'));
    }
  }
  // 预算足够列出全部技能时不输出省略说明
  const full = buildSkillsSection({ skills, query: '技能', budgetChars: 8000 });
  assert.equal(full.includes('（其余 '), false);
  assert.equal(full.split('\n').filter((line) => line.startsWith('- 技能')).length, 20);

  // 极小预算下只保留目录首项与省略说明或返回空串，但绝不超预算
  const tiny = buildSkillsSection({ skills, query: '技能', budgetChars: 150 });
  assert.ok(tiny.length <= 150);
});

test('buildSkillsSection：正文按剩余预算截断并停止追加，目录与正文合计不超预算', () => {
  const skills = Array.from({ length: 40 }, (_, i) =>
    skill({
      slug: `s-${String(i).padStart(2, '0')}`,
      name: `技能${i}`,
      description: '命理占卜与八字排盘',
      content: '命理正文'.repeat(500),
    }),
  );
  const budget = 900;
  const section = buildSkillsSection({ skills, query: '命理 八字', budgetChars: budget });
  assert.ok(section.length <= budget);
  assert.ok(section.includes('## 技能 · 技能0'));
  assert.ok(section.includes('（其余 '));
  // 只加载命中前 3 个
  const blocks = section.match(/## 技能 · 技能\d/g) ?? [];
  assert.ok(blocks.length <= 3);
});

test('buildSkillsSection：目录模式（D-058）只注入带 slug 的目录与 read_skill 提示，不预注入命中正文', () => {
  const section = buildSkillsSection({
    skills: [
      skill({ slug: 'qingsheng', name: '情圣', description: '恋爱话术与聊天分析', content: '情圣正文内容' }),
      skill({ slug: 'docx', name: '文档', description: '处理 docx 文档', content: '文档正文' }),
    ],
    query: '帮我分析这段恋爱聊天',
    budgetChars: 8000,
    directoryOnly: true,
  });
  assert.ok(section.startsWith(`${SKILLS_SECTION_TITLE}\n\n${SKILLS_DIRECTORY_ONLY_NOTE}\n\n${SKILLS_READ_SKILL_HINT}`));
  assert.ok(section.includes('## 技能目录'));
  assert.ok(section.includes('- qingsheng · 情圣：恋爱话术与聊天分析'));
  assert.ok(section.includes('- docx · 文档：处理 docx 文档'));
  assert.equal(section.includes('## 技能 ·'), false);
  assert.equal(section.includes('情圣正文内容'), false);
  assert.equal(section.includes('文档正文'), false);

  // 目录模式同样遵守预算，放不下时返回空串
  assert.equal(
    buildSkillsSection({
      skills: [skill({ slug: 'alpha' })],
      query: 'alpha',
      budgetChars: 50,
      directoryOnly: true,
    }),
    '',
  );
  const bounded = buildSkillsSection({
    skills: Array.from({ length: 20 }, (_, i) =>
      skill({ slug: `skill-${String(i).padStart(2, '0')}`, name: `技能${i}`, description: `描述${i} ${'很长'.repeat(30)}` }),
    ),
    query: '技能',
    budgetChars: 600,
    directoryOnly: true,
  });
  assert.ok(bounded.length <= 600);
  assert.equal(bounded.includes('## 技能 ·'), false);
});

test('buildSkillsSection：描述与名称中的多余空白折叠为单行', () => {
  const section = buildSkillsSection({
    skills: [
      skill({ slug: 'a', name: '  多行\n名称  ', description: '第一行\n\n第二行   第三行' }),
    ],
    query: '无',
    budgetChars: 2000,
  });
  assert.ok(section.includes('- 多行 名称：第一行 第二行 第三行'));
});
