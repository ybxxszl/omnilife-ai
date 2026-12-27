#!/usr/bin/env node
/**
 * 门禁执行器：按 ai-eng.config.json 的 gate.stages 顺序执行，写一份 JSON 运行记录供度量汇总。
 * 纪律：任何阶段不得静默跳过——lint 未启用时必须在配置里显式写明原因，并记为 skip。
 *
 * 用法：
 *   node scripts/gate.mjs [--quick] [--root <dir>] [--report-dir <dir>]
 *   --quick 只跑配置为 quick: true 的阶段（日常/推送前）
 *   报告默认写到 .ai-eng/reports/gate-<时间戳>.json，可用 GATE_REPORT_DIR 覆盖
 * 退出码：0=全部通过（允许带原因 skip）；1=有失败阶段；2=配置错误。
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
// git 空树对象哈希（固定值）：与 check-markdown.mjs 约定，没有更早基线时用作全量新增比对基准
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

export function selectStages(config, quick) {
  const stages = config.gate.stages;
  return quick ? stages.filter((stage) => stage.quick === true) : stages;
}

function gitOutput(root, args) {
  try {
    return execFileSync('git', ['-C', root, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return null;
  }
}

// 本地门禁没有远端基线时，尽量找到可比对的基线；仅当仓库尚无任何提交时退回暂存区模式。
// 存在提交但找不到更早基线（单提交根提交或浅克隆）时返回空树，把全部已跟踪 Markdown 当作新增检查，
// 避免只看暂存区而漏掉已提交的未审批文档。
export function resolveMarkdownBase(root, config) {
  const head = gitOutput(root, ['rev-parse', 'HEAD']);
  if (!head) return null;
  const candidates = [
    config.checks?.markdownPolicy?.baseRef,
    'origin/main',
    'origin/master',
    'main',
    'master',
  ].filter(Boolean);
  const seen = new Set();
  for (const ref of candidates) {
    if (seen.has(ref)) continue;
    seen.add(ref);
    const mergeBase = gitOutput(root, ['merge-base', ref, 'HEAD']);
    if (mergeBase && mergeBase !== head) return ref;
  }
  if (gitOutput(root, ['rev-parse', '--verify', 'HEAD~1'])) return 'HEAD~1';
  return EMPTY_TREE;
}

function shellQuote(value) {
  const text = String(value);
  return /^[\w./@:+~-]+$/.test(text) ? text : `'${text.replace(/'/g, "'\\''")}'`;
}

// 把配置里的策略路径与基线传给检查脚本（脚本本身仍可独立运行，缺省用脚本旁默认策略）
export function augmentStageCommand(stage, { root, config, log = () => {} }) {
  let command = stage.run;
  if (/\bcheck-markdown\.mjs\b/.test(command)) {
    if (!/--policy\b/.test(command)) {
      command += ` --policy ${shellQuote(config.checks?.markdownPolicy?.policy ?? 'scripts/markdown-policy.json')}`;
    }
    if (!/--base\b/.test(command)) {
      const base = resolveMarkdownBase(root, config);
      if (base === EMPTY_TREE) {
        command += ` --base ${EMPTY_TREE}`;
        log('[gate] 未找到更早的 Markdown 基线（单提交或浅克隆），按仓库根起全部已跟踪 Markdown 检查新增');
      } else if (base) command += ` --base ${shellQuote(base)}`;
      else log('[gate] 未找到可用的 Markdown 对比基线，按暂存区检查');
    }
  }
  if (/\bcheck-stale-claims\.mjs\b/.test(command) && !/--policy\b/.test(command)) {
    command += ` --policy ${shellQuote(config.checks?.staleClaims?.policy ?? 'scripts/stale-claims-policy.json')}`;
  }
  return command;
}

// 报告文件名含毫秒，且同一毫秒内重复运行追加序号，避免同秒两次运行互相覆盖（度量少记一次）
export function pickReportFile(dir, finishedAt) {
  const stamp = finishedAt.toISOString().replace(/[-:]/g, '').replace(/\.(\d{3})Z$/, '$1Z');
  let file = path.join(dir, `gate-${stamp}.json`);
  let seq = 1;
  while (existsSync(file)) {
    file = path.join(dir, `gate-${stamp}-${seq}.json`);
    seq += 1;
  }
  return file;
}

export function runGate({ root, quick = false, reportDir, startedAt = new Date(), log = console.log }) {
  const configPath = path.join(root, 'ai-eng.config.json');
  const config = JSON.parse(readFileSync(configPath, 'utf8'));
  const stages = selectStages(config, quick);
  if (stages.length === 0) throw new Error(quick ? '配置里没有 quick: true 的阶段，快速门禁无意义' : 'gate.stages 为空');

  const results = [];
  const startedMs = Date.now();
  for (const stage of stages) {
    const t0 = Date.now();
    log('');
    log('==============================================================');
    log(`>> 门禁阶段：${stage.name}（${stage.id}）`);
    log('==============================================================');
    let status;
    let exitCode = 0;
    let reason;
    if (stage.id === 'lint' && config.gate.lint?.enabled !== true) {
      status = 'skip';
      reason = config.gate.lint?.reason ?? '未启用（缺少原因）';
      log(`[SKIP] ${stage.name}：${reason}`);
    } else {
      const command = augmentStageCommand(stage, { root, config, log });
      if (command !== stage.run) log(`[gate] ${stage.id} 实际命令：${command}`);
      const proc = spawnSync(command, {
        cwd: root,
        shell: true,
        stdio: 'inherit',
        env: process.env,
      });
      exitCode = proc.status === null ? 1 : proc.status;
      status = exitCode === 0 ? 'pass' : 'fail';
    }
    const seconds = Math.round((Date.now() - t0) / 100) / 10;
    results.push({ id: stage.id, name: stage.name, status, seconds, exitCode, ...(reason ? { reason } : {}) });
    log(`[${status.toUpperCase()}] ${stage.name}（${seconds}s）`);
  }

  // lint 未启用且不在 stages 中时，也要在运行记录里落一条 skip 并带原因，避免度量里长期看不到静态检查被跳过
  if (!results.some((r) => r.id === 'lint') && config.gate.lint?.enabled !== true) {
    const reason = config.gate.lint?.reason ?? '未启用（缺少原因）';
    results.push({ id: 'lint', name: '静态检查', status: 'skip', seconds: 0, exitCode: 0, reason });
  }

  const overall = results.some((r) => r.status === 'fail') ? 'fail' : 'pass';
  const finishedAt = new Date();
  const report = {
    schemaVersion: 1,
    tool: 'ai-eng',
    mode: quick ? 'quick' : 'full',
    result: overall,
    startedAt: startedAt.toISOString(),
    finishedAt: finishedAt.toISOString(),
    seconds: Math.round((Date.now() - startedMs) / 100) / 10,
    stages: results,
  };

  const dir = reportDir ?? process.env.GATE_REPORT_DIR ?? path.join(root, config.paths?.reports ?? '.ai-eng/reports');
  mkdirSync(dir, { recursive: true });
  const reportFile = pickReportFile(dir, finishedAt);
  writeFileSync(reportFile, `${JSON.stringify(report, null, 2)}\n`);

  log('');
  log('==============================================================');
  log('门禁结果汇总');
  log('==============================================================');
  for (const r of results) {
    const suffix = r.status === 'pass' || r.status === 'fail' ? `（${r.seconds}s）` : `：${r.reason}`;
    log(`  [${r.status.toUpperCase()}] ${r.name}${suffix}`);
  }
  log(`  运行记录：${path.relative(root, reportFile) || reportFile}`);
  if (overall === 'pass') log(`\n[PASS] 门禁通过（${report.mode}）`);
  else log(`\n[FAIL] 门禁未通过，失败阶段：${results.filter((r) => r.status === 'fail').map((r) => r.name).join('、')}`);

  return { report, reportFile };
}

function readOptionValue(argv, index, arg) {
  const value = argv[index + 1];
  if (value === undefined || value === '' || value.startsWith('--')) throw new Error(`参数 ${arg} 缺少取值`);
  return value;
}

function parseArgs(argv) {
  const options = { root: path.resolve(SCRIPT_DIR, '..'), quick: false, reportDir: null, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--quick') options.quick = true;
    else if (arg === '--root') {
      options.root = path.resolve(readOptionValue(argv, i, arg));
      i += 1;
    } else if (arg === '--report-dir') {
      options.reportDir = path.resolve(readOptionValue(argv, i, arg));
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
    console.log('用法：node scripts/gate.mjs [--quick] [--root <dir>] [--report-dir <dir>]');
    return;
  }
  let outcome;
  try {
    outcome = runGate({ root: options.root, quick: options.quick, reportDir: options.reportDir });
  } catch (err) {
    console.error(`门禁执行失败：${err.message}`);
    process.exit(2);
  }
  if (outcome.report.result !== 'pass') process.exit(1);
}

// 入口判断需比较真实路径：经符号链接绝对路径调用时（如 macOS 的 /tmp、/var）process.argv[1] 与
// import.meta.url 的真实路径可能不同，只比 path.resolve 会让脚本静默不执行并返回 0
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
