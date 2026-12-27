#!/usr/bin/env node
/**
 * 过时口径检查
 *
 * 扫描面向当前维护者与 AI 代理的现行文档、配置和提示词，命中已被推翻的旧口径即失败。
 * 历史决策台账、需求/设计文档中的历史记录不在扫描范围；过时口径的清单由
 * scripts/stale-claims-policy.json 维护，不散写在脚本里。
 *
 * 用法：node scripts/check-stale-claims.mjs [--root <dir>] [--policy <file>]
 * 退出码：0=无命中；1=有命中；2=策略/参数错误。
 */
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_POLICY = path.join(SCRIPT_DIR, 'stale-claims-policy.json');
// 时效扫描默认口径：文档/条目中写 `核对日期：YYYY-MM-DD`，超过 maxAgeDays 天视为待复核
const DEFAULT_FRESHNESS_PATTERN = '核对日期[：:]\\s*(\\d{4}-\\d{2}-\\d{2})';

export function loadPolicy(policyPath) {
  let raw;
  try {
    raw = readFileSync(policyPath, 'utf8');
  } catch (err) {
    throw new Error(`无法读取策略文件 ${policyPath}: ${err.message}`);
  }
  let policy;
  try {
    policy = JSON.parse(raw);
  } catch (err) {
    throw new Error(`策略文件不是合法 JSON ${policyPath}: ${err.message}`);
  }
  if (!policy || !Array.isArray(policy.targets) || !Array.isArray(policy.patterns)) {
    throw new Error('策略文件必须包含 targets 与 patterns 两个数组');
  }
  const patterns = policy.patterns.map((item) => {
    if (!item || typeof item.id !== 'string' || typeof item.pattern !== 'string' || !item.id || !item.pattern) {
      throw new Error('patterns 条目必须包含非空 id 与 pattern');
    }
    try {
      return { ...item, regex: new RegExp(item.pattern) };
    } catch (err) {
      throw new Error(`patterns[${item.id}] 正则无效: ${err.message}`);
    }
  });
  // targets 支持字符串或 { path, optional }；optional 目标缺失只告警，其余缺失视为策略失效
  const targetSpecs = policy.targets.map((item) => {
    if (typeof item === 'string' && item.trim()) return { path: item, optional: false };
    if (item && typeof item === 'object' && typeof item.path === 'string' && item.path.trim()) {
      return { path: item.path, optional: Boolean(item.optional) };
    }
    throw new Error('targets 条目必须是路径字符串或 { path, optional }');
  });
  if (targetSpecs.length === 0) throw new Error('策略文件 targets 不能为空');
  let freshness = null;
  if (policy.freshness !== undefined) {
    const f = policy.freshness;
    if (!f || typeof f !== 'object' || Array.isArray(f)) {
      throw new Error('freshness 必须是对象 { maxAgeDays, pattern? }');
    }
    if (!Number.isInteger(f.maxAgeDays) || f.maxAgeDays < 1) {
      throw new Error('freshness.maxAgeDays 必须是正整数');
    }
    const pattern = f.pattern ?? DEFAULT_FRESHNESS_PATTERN;
    if (typeof pattern !== 'string' || !pattern.trim()) {
      throw new Error('freshness.pattern 必须是非空字符串');
    }
    let regex;
    try {
      regex = new RegExp(pattern);
    } catch (err) {
      throw new Error(`freshness.pattern 正则无效: ${err.message}`);
    }
    freshness = { maxAgeDays: f.maxAgeDays, pattern, regex };
  }
  return { ...policy, patterns, targetSpecs, freshness, ignoreDirs: new Set([...(policy.ignoreDirs ?? [])]) };
}

/** 展开 targets（文件或目录，目录递归）为绝对文件路径列表；同时返回不存在的目标用于告警。 */
export function collectTargetFiles(root, targets, ignoreDirs = new Set()) {
  const files = new Set();
  const missing = [];
  const visit = (abs) => {
    if (!existsSync(abs)) return;
    const st = statSync(abs);
    if (st.isFile()) {
      files.add(abs);
      return;
    }
    if (!st.isDirectory()) return;
    if (ignoreDirs.has(path.basename(abs))) return;
    for (const name of readdirSync(abs).sort()) visit(path.join(abs, name));
  };
  for (const target of targets) {
    const abs = path.resolve(root, target);
    if (!existsSync(abs)) {
      missing.push(target);
      continue;
    }
    visit(abs);
  }
  return { files: [...files], missing };
}

/** 按行扫描文本，返回命中列表。 */
export function scanContent(content, patterns) {
  const hits = [];
  const lines = content.split(/\r?\n/);
  lines.forEach((line, index) => {
    for (const p of patterns) {
      const match = line.match(p.regex);
      if (match) {
        hits.push({
          line: index + 1,
          patternId: p.id,
          match: match[0],
          hint: p.hint ?? '',
          text: line.trim().slice(0, 140),
        });
      }
    }
  });
  return hits;
}

/** 扫描文档中的核对日期，超过 freshness.maxAgeDays 天记为时效违规。 */
export function scanFreshness(content, freshness, now = new Date()) {
  const hits = [];
  if (!freshness) return hits;
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  content.split(/\r?\n/).forEach((line, index) => {
    const match = line.match(freshness.regex);
    if (!match) return;
    const raw = match[1];
    const base = {
      line: index + 1,
      patternId: 'freshness',
      match: match[0],
      text: line.trim().slice(0, 140),
    };
    if (raw === undefined) {
      hits.push({ ...base, hint: 'freshness.pattern 缺少捕获组（需用 (…) 捕获 YYYY-MM-DD 日期）' });
      return;
    }
    const parsed = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? Date.parse(`${raw}T00:00:00Z`) : NaN;
    // 回验解析结果，拦截 2026-02-30 / 2026-02-29 这类会被 Date 滚动到次月的非法日期
    const valid = !Number.isNaN(parsed) && new Date(parsed).toISOString().slice(0, 10) === raw;
    if (!valid) {
      hits.push({ ...base, hint: `核对日期无法解析：${raw}（应为 YYYY-MM-DD）` });
      return;
    }
    const ageDays = Math.floor((today - parsed) / 86400000);
    if (ageDays > freshness.maxAgeDays) {
      hits.push({ ...base, hint: `核对日期 ${raw} 已过 ${ageDays} 天（阈值 ${freshness.maxAgeDays} 天），复核后更新日期` });
    }
  });
  return hits;
}

export function runCheck({ root, policyPath = DEFAULT_POLICY, now = new Date() }) {
  const policy = loadPolicy(policyPath);
  const { files, missing } = collectTargetFiles(
    root,
    policy.targetSpecs.map((spec) => spec.path),
    policy.ignoreDirs,
  );
  const optionalPaths = new Set(policy.targetSpecs.filter((spec) => spec.optional).map((spec) => spec.path));
  const missingRequired = missing.filter((target) => !optionalPaths.has(target));
  const violations = [];
  let freshnessHits = 0;
  for (const abs of files) {
    const rel = path.relative(root, abs).split(path.sep).join('/');
    const content = readFileSync(abs, 'utf8');
    const hits = scanContent(content, policy.patterns);
    for (const hit of hits) violations.push({ file: rel, ...hit });
    if (policy.freshness) {
      const stale = scanFreshness(content, policy.freshness, now);
      freshnessHits += stale.length;
      for (const hit of stale) violations.push({ file: rel, ...hit });
    }
  }
  return { policy, files, missing, missingRequired, violations, freshnessHits };
}

function readOptionValue(argv, index, arg) {
  const value = argv[index + 1];
  if (value === undefined || value === '' || value.startsWith('--')) throw new Error(`参数 ${arg} 缺少取值`);
  return value;
}

function parseArgs(argv) {
  const options = { root: path.resolve(SCRIPT_DIR, '..'), policyPath: DEFAULT_POLICY, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--root') {
      options.root = path.resolve(readOptionValue(argv, i, arg));
      i += 1;
    } else if (arg === '--policy') {
      options.policyPath = path.resolve(readOptionValue(argv, i, arg));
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
    console.log('用法：node scripts/check-stale-claims.mjs [--root <dir>] [--policy <file>]');
    return;
  }
  let result;
  try {
    result = runCheck(options);
  } catch (err) {
    console.error(`过时口径检查失败：${err.message}`);
    process.exit(2);
  }
  for (const target of result.missing) console.warn(`[跳过] 策略目标不存在：${target}`);
  if (result.missingRequired.length > 0) {
    console.error(`过时口径检查未通过：策略目标不存在（${result.missingRequired.join('、')}）。请修正 scripts/stale-claims-policy.json 的目标路径，或在确认可选后标记 optional: true。`);
    process.exit(1);
  }
  const { files, violations } = result;
  if (violations.length === 0) {
    console.log(`过时口径检查通过：扫描 ${files.length} 个文件，0 处命中。`);
    return;
  }
  console.error(`过时口径检查未通过：扫描 ${files.length} 个文件，命中 ${violations.length} 处过时口径：`);
  for (const v of violations) {
    console.error(`  ${v.file}:${v.line} [${v.patternId}] ${v.text}`);
    if (v.hint) console.error(`    → ${v.hint}`);
  }
  console.error('请同步修正上述现行文档/配置，或在 scripts/stale-claims-policy.json 中说明豁免依据。');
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
