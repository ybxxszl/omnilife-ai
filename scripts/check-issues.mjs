#!/usr/bin/env node
/**
 * 问题与规避台账检查
 *
 * 校验 docs/治理/问题与规避.md（路径来自 ai-eng.config.json 的 paths.issues）：
 * - 条目编号从 1 起连续、无重复、不复用；
 * - 每条字段齐全（环境 / 现象 / 原因 / 解法 / 已并入 / 状态）且非占位；
 * - 状态取值合法，且与所在分区一致（第一区「仍在生效」只能写规避中/未解决，第二区「已解决」只能写已解决）；
 * - 速查表引用的条目存在，且第一区每个条目都在速查表里出现（开工前只读速查即可规避）。
 *
 * 用法：node scripts/check-issues.mjs [--root <dir>]
 * 退出码：0=通过；1=台账不合规或缺失；2=参数/配置错误。
 */
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ISSUES = 'docs/治理/问题与规避.md';
const REQUIRED_FIELDS = ['环境', '现象', '原因', '解法', '已并入', '状态'];
const STATUS_VALUES = ['规避中', '未解决', '已解决'];
const ACTIVE_STATUSES = ['规避中', '未解决'];
const RESOLVED_STATUS = '已解决';

function loadConfigFile(root) {
  const file = path.join(root, 'ai-eng.config.json');
  if (!existsSync(file)) return {};
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    throw new Error(`ai-eng.config.json 不是合法 JSON：${err.message}`);
  }
}

/** 去掉围栏代码块，保留原始行号（被移除的行替换为空行）。 */
export function stripFences(content) {
  const lines = content.split(/\r?\n/);
  const out = [];
  let fence = null;
  for (const line of lines) {
    const match = line.match(/^\s*(```+|~~~+)/);
    if (match) {
      if (!fence) fence = match[1][0];
      else if (match[1][0] === fence) fence = null;
      out.push('');
      continue;
    }
    out.push(fence ? '' : line);
  }
  return out;
}

export function parseIssues(content) {
  const lines = stripFences(content);
  const entries = [];
  const violations = [];
  let zone = null; // 'active' | 'resolved' | null
  let current = null;
  const quickRefs = new Set();
  let inQuick = false;

  const finish = () => {
    if (!current) return;
    const zone = current.zone;
    const fields = current.fields;
    for (const key of REQUIRED_FIELDS) {
      const value = (fields[key] ?? '').trim();
      if (!value || /^[<＜].*[>＞]$/.test(value) || value === '—' || value === '-') {
        violations.push({ line: current.line, id: current.id, reason: `条目缺少有效字段「${key}」` });
      }
    }
    const status = (fields['状态'] ?? '').trim();
    if (status && !STATUS_VALUES.includes(status)) {
      violations.push({ line: current.line, id: current.id, reason: `状态只能是 ${STATUS_VALUES.join('/')}（当前：${status}）` });
    } else if (status) {
      if (zone === 'active' && !ACTIVE_STATUSES.includes(status)) {
        violations.push({ line: current.line, id: current.id, reason: `第一区「仍在生效」的条目状态不能是「${status}」；修好后移到第二区「已解决」` });
      } else if (zone === 'resolved' && status !== RESOLVED_STATUS) {
        violations.push({ line: current.line, id: current.id, reason: `第二区「已解决」的条目状态必须是「${RESOLVED_STATUS}」（当前：${status}）` });
      }
    }
    entries.push(current);
    current = null;
  };

  lines.forEach((line, index) => {
    const lineNo = index + 1;
    if (/^##\s*一、/.test(line)) {
      finish();
      zone = 'active';
      inQuick = false;
      return;
    }
    if (/^##\s*二、/.test(line)) {
      finish();
      zone = 'resolved';
      inQuick = false;
      return;
    }
    if (/^##\s*速查/.test(line)) {
      finish();
      zone = null;
      inQuick = true;
      return;
    }
    if (inQuick && line.startsWith('|')) {
      for (const match of line.matchAll(/#(\d+)/g)) quickRefs.add(Number(match[1]));
      return;
    }
    if (/^###\s+#/.test(line)) {
      finish();
      const match = line.match(/^###\s+#(\d+)\s*[｜|]\s*(.+?)\s*[｜|]\s*(.+?)\s*$/);
      if (!match) {
        violations.push({ line: lineNo, id: null, reason: '条目标题格式应为「### #N ｜ <主题> ｜ <一句话现象>」' });
        current = { id: null, line: lineNo, title: line.trim(), fields: {}, zone };
        return;
      }
      current = { id: Number(match[1]), line: lineNo, title: match[2], symptom: match[3], fields: {}, zone };
      return;
    }
    if (current) {
      const field = line.match(/^\s*[-*]\s*(?:\*\*)?([^：:*]+)(?:\*\*)?[：:]\s*(.*)$/);
      if (field) {
        const key = field[1].trim();
        if (REQUIRED_FIELDS.includes(key)) current.fields[key] = field[2].trim();
      }
    }
  });
  finish();

  // 编号：从 1 起连续、无重复
  const ids = entries.map((entry) => entry.id).filter((id) => id != null);
  const seen = new Set();
  for (const entry of entries) {
    if (entry.id == null) continue;
    if (seen.has(entry.id)) {
      violations.push({ line: entry.line, id: entry.id, reason: `条目编号重复：#${entry.id}（编号连续递增、不复用）` });
    }
    seen.add(entry.id);
  }
  const maxId = ids.length > 0 ? Math.max(...ids) : 0;
  for (let n = 1; n <= maxId; n += 1) {
    if (!seen.has(n)) violations.push({ line: 0, id: n, reason: `条目编号缺号：#${n}（编号从 1 起连续递增、不复用）` });
  }

  // 速查表：引用必须存在；第一区条目必须出现在速查表
  for (const ref of quickRefs) {
    if (!seen.has(ref)) violations.push({ line: 0, id: ref, reason: `速查表引用了不存在的条目：#${ref}` });
  }
  for (const entry of entries) {
    if (entry.zone === 'active' && entry.id != null && !quickRefs.has(entry.id)) {
      violations.push({ line: entry.line, id: entry.id, reason: `仍在生效的条目 #${entry.id} 未登记到顶部速查表` });
    }
  }

  return {
    entries,
    quickRefs,
    violations,
    active: entries.filter((entry) => entry.zone === 'active').length,
    resolved: entries.filter((entry) => entry.zone === 'resolved').length,
  };
}

export function runCheck({ root, config: providedConfig = null }) {
  const config = providedConfig ?? loadConfigFile(root);
  const rel = config?.paths?.issues ?? DEFAULT_ISSUES;
  const abs = path.resolve(root, rel);
  if (!existsSync(abs)) {
    return {
      file: rel,
      missing: true,
      entries: 0,
      active: 0,
      resolved: 0,
      violations: [{ line: 0, id: null, reason: `缺少问题与规避台账：${rel}（可执行 ai-eng upgrade / adopt 获取模板，并按 Markdown 审批流程提交）` }],
    };
  }
  const parsed = parseIssues(readFileSync(abs, 'utf8'));
  return {
    file: rel,
    missing: false,
    entries: parsed.entries.length,
    active: parsed.active,
    resolved: parsed.resolved,
    violations: parsed.violations.map((v) => ({ ...v, file: rel })),
  };
}

function readOptionValue(argv, index, arg) {
  const value = argv[index + 1];
  if (value === undefined || value === '' || value.startsWith('--')) throw new Error(`参数 ${arg} 缺少取值`);
  return value;
}

function parseArgs(argv) {
  const options = { root: path.resolve(SCRIPT_DIR, '..'), help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--root') {
      options.root = path.resolve(readOptionValue(argv, i, arg));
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
    console.log('用法：node scripts/check-issues.mjs [--root <dir>]');
    return;
  }
  let result;
  try {
    result = runCheck(options);
  } catch (err) {
    console.error(`问题与规避台账检查失败：${err.message}`);
    process.exit(2);
  }
  if (result.violations.length === 0) {
    console.log(`问题与规避台账检查通过：共 ${result.entries} 条（仍在生效 ${result.active}，已解决 ${result.resolved}）。`);
    return;
  }
  console.error(`问题与规避台账检查未通过（${result.file}）：发现 ${result.violations.length} 处问题：`);
  for (const v of result.violations) {
    const where = v.line > 0 ? `${v.file}:${v.line}` : result.file;
    const id = v.id != null ? ` #${v.id}` : '';
    console.error(`  ${where}${id}：${v.reason}`);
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
