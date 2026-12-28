#!/usr/bin/env node
/**
 * Markdown 新增审批检查
 *
 * 规则：新增 Markdown 文档必须先在 scripts/markdown-policy.json 的人工审批清单登记（路径、用途、审批记录），
 * 且审批登记必须在受信任的基线提交里（不能在本次文档改动中顺手登记）：
 *   - --base 模式从基线分支/提交读取审批清单，登记需先合入该基线（如 main），再在分支/PR 新增文档；
 *   - 未传 --base（pre-commit）时从 HEAD 读取审批清单，登记须先于文档单独提交。
 * 新增路径用 --no-renames 检测，重命名/复制的目标视同新增。
 * 例外：`paths.managed`（默认 `.ai-eng/`）下的机器生成 Markdown（如抽检证据包）不属于文档审批范围。
 *
 * 用法：
 *   node scripts/check-md-approval.mjs                检查暂存区新增（pre-commit）
 *   node scripts/check-md-approval.mjs --base <ref>   检查相对分支/提交的新增（CI / 交付前）
 *   可选 --root <dir> 指定仓库根（默认脚本上级目录）
 * 退出码：0=通过；1=有未获批新增；2=参数或策略错误。
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_POLICY = 'scripts/markdown-policy.json';
const MD_EXT = /\.(?:md|markdown|mdown|mkd|mkdn|mdwn|mdtxt|mdtext)$/i;
// 空树对象哈希：用于单提交/浅克隆等没有更早基线时，把仓库根起的全部已跟踪 Markdown 当作新增比对
export const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

function readOptionValue(argv, index, arg) {
  const value = argv[index + 1];
  if (value === undefined || value === '' || value.startsWith('--')) throw new Error(`参数 ${arg} 缺少取值`);
  return value;
}

function git(root, ...args) {
  return execFileSync('git', ['-C', root, ...args], {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
}

export function parseApprovals(policy, source) {  const entries = Array.isArray(policy) ? [] : policy?.approvedAdditions;
  if (!Array.isArray(entries)) throw new Error(`${source} 必须包含 approvedAdditions 数组`);
  return entries.map((entry, index) => {
    const { path: p, purpose, approval } = entry ?? {};
    if (![p, purpose, approval].every((value) => typeof value === 'string' && value.trim())) {
      throw new Error(`${source} approvedAdditions[${index}] 必须填写 path、purpose 和 approval`);
    }
    return { path: p, purpose, approval };
  });
}

// 机器生成产物目录（paths.managed，默认 .ai-eng/）下的 Markdown（如抽检证据包）不属于文档审批范围
export function managedMarkdownPrefix(root) {
  const fallback = '.ai-eng/';
  const configPath = path.join(root, 'ai-eng.config.json');
  if (!existsSync(configPath)) return fallback;
  try {
    const config = JSON.parse(readFileSync(configPath, 'utf8'));
    const managed = String(config?.paths?.managed ?? '').replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/\/+$/, '');
    return managed && managed !== '.' ? `${managed}/` : fallback;
  } catch {
    return fallback;
  }
}

export function runCheck({ root, base, policyPath = DEFAULT_POLICY }) {
  let range;
  let approvalRef;
  if (!base) {
    range = ['--cached'];
    approvalRef = 'HEAD';
  } else if (base === EMPTY_TREE) {
    // 与空树比较（工作树含已提交与暂存改动），避免单提交/浅克隆仓库绕过审批检查
    range = [EMPTY_TREE];
    approvalRef = 'HEAD';
  } else if (base.startsWith('-')) {
    throw new Error('用法：node scripts/check-md-approval.mjs [--base <目标分支或提交>]');
  } else {
    try {
      const mergeBase = git(root, 'merge-base', base, 'HEAD').trim();
      range = [mergeBase, 'HEAD'];
      approvalRef = base;
    } catch {
      throw new Error(`无法确定 Markdown 检查基线（${base} 与 HEAD）。请获取目标分支和完整提交历史。`);
    }
  }

  let rawPolicy;
  let policySource;
  try {
    rawPolicy = git(root, 'show', `${approvalRef}:${policyPath}`);
    policySource = `${approvalRef}:${policyPath}`;
  } catch {
    if (base) {
      // 基线模式必须从受信任基线读取策略；基线缺少策略时直接失败，绝不回退读取工作树（否则分支可自带策略放行自己）
      const baseline = base === EMPTY_TREE ? 'HEAD' : base;
      throw new Error(`无法从受信任基线 ${baseline} 读取 Markdown 审批策略 ${policyPath}；请先把策略文件合入基线，再在分支新增文档`);
    }
    const localPath = path.resolve(root, policyPath);
    if (!existsSync(localPath)) throw new Error(`无法读取 Markdown 审批策略 ${policyPath}`);
    rawPolicy = readFileSync(localPath, 'utf8');
    policySource = policyPath;
  }
  let policy;
  try {
    policy = JSON.parse(rawPolicy);
  } catch (err) {
    throw new Error(`${policySource} 不是合法 JSON：${err.message}`);
  }

  const approvals = parseApprovals(policy, policySource);
  const allowed = new Set(approvals.map((entry) => entry.path));
  const managedPrefix = managedMarkdownPrefix(root);
  const added = git(root, 'diff', '--name-only', '-z', '--no-renames', '--diff-filter=A', ...range, '--');
  const rejected = added
    .split('\0')
    .filter((p) => p && MD_EXT.test(p) && !allowed.has(p) && !p.startsWith(managedPrefix));
  return { rejected, added: added.split('\0').filter(Boolean), approvals };
}

function parseArgs(argv) {
  const options = { root: path.resolve(SCRIPT_DIR, '..'), base: null, policyPath: DEFAULT_POLICY, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--root') {
      options.root = path.resolve(readOptionValue(argv, i, arg));
      i += 1;
    } else if (arg === '--base') {
      options.base = readOptionValue(argv, i, arg);
      i += 1;
    } else if (arg === '--policy') {
      options.policyPath = readOptionValue(argv, i, arg);
      i += 1;
    } else if (arg === '-h' || arg === '--help') options.help = true;
    else throw new Error(`未知参数：${arg}`);
  }
  return options;
}

function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(err.message);
    process.exit(2);
  }
  if (options.help) {
    console.log('用法：node scripts/check-md-approval.mjs [--base <目标分支或提交>] [--root <dir>]');
    return;
  }
  let result;
  try {
    result = runCheck(options);
  } catch (err) {
    console.error(err.message);
    process.exit(2);
  }
  if (result.rejected.length === 0) {
    console.log('Markdown 入库检查通过。');
    return;
  }
  for (const p of result.rejected) {
    console.error(`${JSON.stringify(p)}：新增 Markdown 未获准。请更新已有文档；确需新增时，由项目负责人单独审批，人工在 scripts/markdown-policy.json 登记路径、用途和审批记录，并先在基线分支单独提交该登记（合入主干，不能与新增文档同批提交），再在分支/PR 新增该文件。`);
  }
  process.exit(1);
}

// 经符号链接绝对路径调用时也需识别入口（真实路径比较）
function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  }
}

if (isMainModule()) {
  main();
}
