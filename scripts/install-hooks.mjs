#!/usr/bin/env node
// 安装 git 钩子：把 core.hooksPath 指向 scripts/hooks，钩子随仓库版本化。
// 应急跳过：git commit --no-verify / git push --no-verify（禁止常态绕过）。
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const hooksDir = path.join(root, 'scripts', 'hooks');
if (!existsSync(hooksDir)) {
  console.error(`缺少钩子目录：${hooksDir}`);
  process.exit(2);
}
for (const name of ['pre-commit', 'pre-push']) {
  const file = path.join(hooksDir, name);
  if (existsSync(file)) chmodSync(file, 0o755);
}
let toplevel;
try {
  const inside = execFileSync('git', ['-C', root, 'rev-parse', '--is-inside-work-tree'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
  if (inside !== 'true') throw new Error('not a work tree');
  toplevel = execFileSync('git', ['-C', root, 'rev-parse', '--show-toplevel'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
} catch {
  console.error(`当前目录不是 git 仓库：${root}。请先执行 git init 再安装钩子。`);
  process.exit(2);
}
const sameRoot = (a, b) => {
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    return path.resolve(a) === path.resolve(b);
  }
};
if (!sameRoot(toplevel, root)) {
  console.error(`项目目录不是独立 git 仓库根：${root}（当前属于仓库：${toplevel}）。请先在项目目录执行 git init 再安装钩子，避免改写父仓库配置。`);
  process.exit(2);
}
try {
  execFileSync('git', ['-C', root, 'config', 'core.hooksPath', 'scripts/hooks'], { stdio: 'inherit' });
} catch (err) {
  console.error(`安装 git 钩子失败：${String(err.message).split('\n')[0]}`);
  process.exit(2);
}
console.log('已安装 git 钩子（core.hooksPath = scripts/hooks）');
console.log('  pre-commit：Markdown 新增审批检查；pre-push：快速门禁');
console.log('应急跳过：git commit --no-verify / git push --no-verify（禁止常态绕过）');
