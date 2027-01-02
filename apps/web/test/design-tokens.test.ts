import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const webRoot = path.resolve(__dirname, '../..');
const css = readFileSync(path.join(webRoot, 'src/app/globals.css'), 'utf8');
const rootEnd = css.indexOf('\n}\n', css.indexOf(':root {')) + 3;
const rootBlock = css.slice(0, rootEnd);
const outsideRoot = css.slice(rootEnd);

function collectSourceFiles(dir: string, acc: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) collectSourceFiles(full, acc);
    else if (/\.(ts|tsx)$/.test(name)) acc.push(full);
  }
  return acc;
}

test('字号收口（F-12）：globals.css 全部字号经 var(--text-*) 且档位 ≤ 8', () => {
  const used = [...outsideRoot.matchAll(/font-size:\s*([^;]+);/g)].map((m) => m[1].trim());
  assert.ok(used.length > 0, '应能扫描到字号声明');
  const tokens = new Set<string>();
  for (const value of used) {
    const match = /^var\(--text-([a-z0-9]+)\)$/.exec(value);
    assert.ok(match, `字号必须使用 --text-* 令牌，发现字面量：${value}`);
    tokens.add(match[1]);
  }
  assert.ok(tokens.size <= 8, `字号档位应 ≤ 8，实际 ${tokens.size}：${[...tokens].join(', ')}`);
  for (const name of tokens) {
    assert.ok(rootBlock.includes(`--text-${name}:`), `令牌 --text-${name} 应在 :root 定义`);
  }
});

test(':root 外不写颜色字面量（F-13）', () => {
  const literals = outsideRoot.match(/#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)/g) ?? [];
  assert.deepEqual(literals, [], `:root 外不应出现颜色字面量：${literals.join(', ')}`);
});

test('设计令牌齐备：表面、遮罩、阴影、高亮、圆角、间距与 on-danger（F-13）', () => {
  for (const token of [
    '--surface-1:',
    '--surface-2:',
    '--overlay:',
    '--shadow-drawer:',
    '--shadow-dialog:',
    '--highlight-bg:',
    '--mask-fade:',
    '--on-danger:',
    '--radius-xs:',
    '--radius-pill:',
    '--space-1:',
    '--space-6:',
  ]) {
    assert.ok(rootBlock.includes(token), `缺少令牌 ${token}`);
  }
});

test('原生 confirm 归零（F-03）：源码不再调用 window.confirm', () => {
  const files = collectSourceFiles(path.join(webRoot, 'src'));
  const offenders = files.filter((file) => readFileSync(file, 'utf8').includes('window.confirm'));
  assert.deepEqual(offenders, [], `仍有源码使用 window.confirm：${offenders.join(', ')}`);
});

test('inbox 列表复用 mem 规则（F-13）：不再重复声明 .inbox-item-title / .inbox-content', () => {
  assert.equal((outsideRoot.match(/\n\.inbox-item-title\s*\{/g) ?? []).length, 1, '.inbox-item-title 只应出现在合并选择器里');
  assert.equal((outsideRoot.match(/\n\.inbox-content\s*\{/g) ?? []).length, 1, '.inbox-content 只应出现在合并选择器里');
  assert.ok(outsideRoot.includes('.mem-item-title,\n.inbox-item-title {'), '应合并选择器');
});
