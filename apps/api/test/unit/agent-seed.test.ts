import assert from 'node:assert/strict';
import { test } from 'node:test';

import { AGENT_SEEDS, DEFAULT_AGENT_SLUG, DEFAULT_USER_PROFILE } from '../../src/agents/agent-seed';

test('助手种子：7 个助手、slug 唯一、main 为默认且排序第一', () => {
  assert.equal(AGENT_SEEDS.length, 7);
  assert.deepEqual(
    AGENT_SEEDS.map((seed) => seed.slug),
    ['main', 'coder', 'listener', 'lifer', 'worker', 'lover', 'seer'],
  );
  assert.equal(new Set(AGENT_SEEDS.map((seed) => seed.slug)).size, 7);
  assert.equal(AGENT_SEEDS.filter((seed) => seed.isDefault).length, 1);
  assert.equal(AGENT_SEEDS.find((seed) => seed.isDefault)?.slug, DEFAULT_AGENT_SLUG);
  assert.deepEqual(
    AGENT_SEEDS.map((seed) => seed.sortOrder),
    [0, 1, 2, 3, 4, 5, 6],
  );
});

test('助手种子：名称、emoji、人格与规则非空，且不含 openclaw 环境专属路径', () => {
  for (const seed of AGENT_SEEDS) {
    assert.ok(seed.name.trim().length > 0, `${seed.slug} 缺名称`);
    assert.ok(seed.emoji.trim().length > 0, `${seed.slug} 缺 emoji`);
    assert.ok(seed.theme.trim().length > 0, `${seed.slug} 缺定位`);
    assert.ok(seed.identity.trim().length > 0, `${seed.slug} 缺 identity`);
    assert.ok(seed.soul.trim().length > 0, `${seed.slug} 缺 soul`);
    assert.ok(seed.rules.trim().length > 0, `${seed.slug} 缺 rules`);
    const text = `${seed.identity}\n${seed.soul}\n${seed.rules}`;
    assert.equal(text.includes('opencode'), false, `${seed.slug} 不应含 opencode 工具说明`);
    assert.equal(text.includes('memory/'), false, `${seed.slug} 不应含 openclaw 文件路径`);
    assert.equal(text.includes('reference/'), false, `${seed.slug} 不应含 openclaw 资源路径`);
  }
});

test('默认用户画像非空且包含称呼与时区', () => {
  assert.ok(DEFAULT_USER_PROFILE.includes('一不小心睡着了'));
  assert.ok(DEFAULT_USER_PROFILE.includes('Asia/Shanghai'));
});
