#!/usr/bin/env node
/**
 * 交付追溯检查：已完成的批次（默认 done）必须在 git 历史里有包含批次编号的提交，
 * 或批次记录正文（`提交：` 行）中声明存在且有效的提交 SHA；编号需符合配置的提交编号模式（checks.trace.commitPattern）。
 * 批次状态写成无法识别的值时视为缺口，避免批次静默脱离追溯。
 * 目的：避免“文档标记 done 但找不到对应提交”的追溯缺口。
 *
 * 用法：node scripts/check-req-trace.mjs [--root <dir>] [--states done,reviewed]
 * 退出码：0=通过；1=存在追溯缺口；2=参数或环境错误。
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));

// 与基线 core/src/batch.mjs 保持同一套状态与提交 SHA 解析规则（脚本需在生成项目内独立运行，故保留副本；
// 新增状态或别名时两处同步，并由基线测试校验一致性）
export const BATCH_STATES = ['draft', 'confirmed', 'in-dev', 'reviewed', 'done', 'rejected'];
export const BATCH_STATE_ALIASES = {
  草稿: 'draft',
  待确认: 'draft',
  已确认: 'confirmed',
  确认: 'confirmed',
  开发中: 'in-dev',
  开发: 'in-dev',
  已评审: 'reviewed',
  评审中: 'reviewed',
  已审核: 'reviewed',
  已完成: 'done',
  完成: 'done',
  已拒绝: 'rejected',
  拒绝: 'rejected',
};
const STATE_LINE = /^\s*(?:\*\*)?状态[：:]\s*(?:\*\*)?\s*([A-Za-z][A-Za-z-]*|[^\s*：:]+)/m;

export function parseBatchState(content) {
  const match = content.match(STATE_LINE);
  if (!match) return 'unknown';
  const raw = match[1].trim();
  const lower = raw.toLowerCase();
  if (BATCH_STATES.includes(lower)) return lower;
  return BATCH_STATE_ALIASES[raw] ?? 'unknown';
}

export function extractCommitShas(content) {
  const shas = new Set();
  for (const line of content.split(/\r?\n/)) {
    const match = line.match(/^\s*(?:[-*]\s*)?(?:\*\*)?(?:提交|commit(?:s)?|sha)(?:\*\*)?[：:]\s*(.+)$/i);
    if (!match) continue;
    for (const token of match[1].matchAll(/\b[0-9a-f]{7,40}\b/gi)) shas.add(token[0].toLowerCase());
  }
  return [...shas];
}

function commitExists(root, sha) {
  try {
    git(root, ['rev-parse', '--verify', '--quiet', `${sha}^{commit}`]);
    return true;
  } catch {
    return false;
  }
}

function git(root, args) {
  return execFileSync('git', ['-C', root, ...args], {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
}

function loadConfigFile(root) {
  const file = path.join(root, 'ai-eng.config.json');
  if (!existsSync(file)) return { paths: { requirements: 'docs/交付' }, checks: {} };
  return JSON.parse(readFileSync(file, 'utf8'));
}

export function listBatches(root, requirementsDir) {
  const reqDir = path.resolve(root, requirementsDir);
  if (!existsSync(reqDir)) return [];
  const out = [];
  const walk = (abs) => {
    for (const entry of readdirSync(abs).sort()) {
      const child = path.join(abs, entry);
      if (statSync(child).isDirectory()) {
        walk(child);
        continue;
      }
      if (!entry.endsWith('.md') || entry === 'README.md' || entry.startsWith('_')) continue;
      const content = readFileSync(child, 'utf8');
      const rel = path.relative(root, child).split(path.sep).join('/');
      out.push({
        id: path.basename(entry, '.md'),
        file: rel,
        abs: child,
        state: parseBatchState(content),
      });
    }
  };
  walk(reqDir);
  return out;
}

export function runCheck({ root, states = ['done'] }) {
  const config = loadConfigFile(root);
  const requirementsDir = config.paths?.requirements ?? 'docs/交付';
  let isGit = false;
  try {
    isGit = git(root, ['rev-parse', '--is-inside-work-tree']).trim() === 'true';
  } catch {
    isGit = false;
  }
  if (!isGit) throw new Error(`追溯检查需要 git 仓库：${root}`);
  const pattern = config.checks?.trace?.commitPattern ? new RegExp(config.checks.trace.commitPattern) : null;
  const allBatches = listBatches(root, requirementsDir);
  const batches = allBatches.filter((batch) => states.includes(batch.state));
  const violations = [];
  // 批次记录状态写错（拼写错误或非标准写法）会让批次静默脱离追溯检查，这里显式报缺口
  for (const batch of allBatches) {
    if (batch.state !== 'unknown') continue;
    if (!/^(REQ|BUG|CR)-/.test(batch.id)) continue;
    violations.push({
      id: batch.id,
      file: batch.file,
      reason: `无法识别批次状态：请使用 ${BATCH_STATES.join('/')}（或对应中文写法，如“已完成”）`,
    });
  }
  for (const batch of batches) {
    if (pattern && !pattern.test(batch.id)) {
      violations.push({
        id: batch.id,
        file: batch.file,
        reason: `批次编号不符合提交编号模式 ${config.checks.trace.commitPattern}`,
      });
    }
    const content = readFileSync(batch.abs, 'utf8');
    let commits = '';
    try {
      commits = git(root, ['log', '--format=%h', '--fixed-strings', `--grep=${batch.id}`, 'HEAD']).trim();
    } catch (err) {
      throw new Error(`无法读取提交历史：${err.message}`);
    }
    // 批次记录里显式声明的有效提交 SHA 同样满足追溯（兼容 squash/rebase 后提交信息不再含编号）
    const recorded = extractCommitShas(content).filter((sha) => commitExists(root, sha));
    if (!commits && recorded.length === 0) {
      violations.push({
        id: batch.id,
        file: batch.file,
        reason: `批次状态为 ${batch.state}，但 git 历史中没有提交信息包含 ${batch.id} 的提交，且批次记录未声明有效提交 SHA`,
      });
    }
  }
  return { batches: batches.length, checkedStates: states, violations };
}

function readOptionValue(argv, index, arg) {
  const value = argv[index + 1];
  if (value === undefined || value === '' || value.startsWith('--')) throw new Error(`参数 ${arg} 缺少取值`);
  return value;
}

function parseArgs(argv) {
  const options = { root: path.resolve(SCRIPT_DIR, '..'), states: ['done'], help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--root') {
      options.root = path.resolve(readOptionValue(argv, i, arg));
      i += 1;
    } else if (arg === '--states') {
      const names = readOptionValue(argv, i, arg).split(',').map((s) => s.trim()).filter(Boolean);
      const allowed = new Set(['draft', 'confirmed', 'in-dev', 'reviewed', 'done', 'rejected']);
      if (names.length === 0 || names.some((name) => !allowed.has(name))) {
        throw new Error(`--states 只能取 ${[...allowed].join('、')}（逗号分隔）`);
      }
      options.states = names;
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
    console.log('用法：node scripts/check-req-trace.mjs [--root <dir>] [--states done,reviewed]');
    return;
  }
  let result;
  try {
    result = runCheck(options);
  } catch (err) {
    console.error(`追溯检查失败：${err.message}`);
    process.exit(2);
  }
  if (result.violations.length === 0) {
    console.log(`追溯检查通过：检查 ${result.batches} 个 ${result.checkedStates.join('/')} 批次，均有关联提交。`);
    return;
  }
  console.error(`追溯检查未通过：检查 ${result.batches} 个批次，发现 ${result.violations.length} 处缺口：`);
  for (const v of result.violations) {
    console.error(`  ${v.id}（${v.file}）：${v.reason}`);
  }
  console.error('请在提交信息中附上批次编号（REQ/BUG/CR-YYYYMMDD-短名），或在批次记录“提交：”后写入提交 SHA，或核对批次状态是否更新过早。');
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
