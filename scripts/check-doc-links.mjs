#!/usr/bin/env node
/**
 * 文档引用检查：扫描配置中的现行文档与提示词，发现指向不存在本地文件的 Markdown 链接即失败。
 * 覆盖行内链接/图片、引用式链接定义（[ref]: path）与 HTML href/src；指向 Markdown 的 #锚点会校对标题/显式锚点。
 * 跳过外部链接（http/https/mailto/tel/data/javascript）与代码块（``` / ~~~）内的示例。
 *
 * 用法：node scripts/check-doc-links.mjs [--root <dir>] [--config <file>] [--roots <a,b,c>] [--max <n>]
 * 退出码：0=通过；1=存在失效引用；2=配置或参数错误。
 */
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));

function stripCode(content) {
  // 去掉 ``` 与 ~~~ 围栏代码块内容（保留换行以对齐行号），再去掉行内代码
  return content
    .replace(/^[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?^[ \t]*\1[ \t]*$/gm, (block) => block.replace(/[^\n]/g, ''))
    .replace(/`[^`\n]*`/g, '');
}

const EXTERNAL = /^(?:https?:|mailto:|tel:|data:|javascript:)/i;

function decodeSafe(value) {
  try {
    return decodeURI(value);
  } catch {
    return value;
  }
}

function cleanTarget(raw) {
  let target = raw.trim();
  if (target.startsWith('<') && target.endsWith('>')) target = target.slice(1, -1).trim();
  return target.replace(/\s+["'][^"']*["']\s*$/, '').trim();
}

// 提取 Markdown 行内链接/图片、引用式定义（[ref]: path）与 HTML href/src 中的本地目标；
// includeAnchors=false 时跳过纯页内锚点（保持 extractLocalLinks 既有语义）
export function extractLinkEntries(content, { includeAnchors = true } = {}) {
  const links = [];
  const lines = stripCode(content).split(/\r?\n/);
  lines.forEach((line, index) => {
    const add = (raw) => {
      const target = cleanTarget(raw);
      if (!target || EXTERNAL.test(target)) return;
      if (target.startsWith('#')) {
        if (includeAnchors) links.push({ line: index + 1, target });
        return;
      }
      links.push({ line: index + 1, target });
    };
    for (const match of line.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)) add(match[1]);
    const def = line.match(/^\s{0,3}\[[^\]]+\]:\s*(?:<([^>]+)>|(\S+))/);
    if (def) add(def[1] ?? def[2]);
    for (const match of line.matchAll(/\b(?:href|src)\s*=\s*["']([^"']+)["']/gi)) add(match[1]);
  });
  return links;
}

export function extractLocalLinks(content) {
  return extractLinkEntries(content, { includeAnchors: false });
}

// GitHub 风格标题锚点：小写、去标点、空格转连字符、保留 CJK/字母/数字；重名追加 -1/-2
export function slugifyHeading(text) {
  return text
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_~]/g, '')
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s+/g, '-');
}

function collectAnchors(content) {
  const anchors = new Set();
  const seen = new Map();
  for (const line of stripCode(content).split(/\r?\n/)) {
    const heading = line.match(/^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/);
    if (heading) {
      const base = slugifyHeading(heading[1]);
      const count = seen.get(base) ?? 0;
      seen.set(base, count + 1);
      anchors.add(count === 0 ? base : `${base}-${count}`);
    }
    for (const match of line.matchAll(/<[a-zA-Z][\w-]*\b[^>]*\b(?:name|id)\s*=\s*["']([^"']+)["']/gi)) {
      anchors.add(match[1]);
    }
  }
  return anchors;
}

export function runCheck({ root, config, roots: rootsOverride = null }) {
  const roots = rootsOverride ?? config?.checks?.docLinks?.roots ?? ['CLAUDE.md', 'AGENTS.md', 'README.md', 'README.en.md', 'docs', '.claude', '.opencode/agents'];
  const ignore = new Set(config?.checks?.docLinks?.ignore ?? ['.git', 'node_modules', '.ai-eng']);
  const files = new Set();
  const visit = (abs) => {
    if (!existsSync(abs)) return;
    const st = statSync(abs);
    if (st.isFile()) {
      if (/\.md$/i.test(abs)) files.add(abs);
      return;
    }
    if (!st.isDirectory() || ignore.has(path.basename(abs))) return;
    for (const name of readdirSync(abs).sort()) visit(path.join(abs, name));
  };
  for (const rel of roots) visit(path.resolve(root, rel));

  const anchorCache = new Map();
  const anchorsOf = (abs) => {
    if (!anchorCache.has(abs)) anchorCache.set(abs, collectAnchors(readFileSync(abs, 'utf8')));
    return anchorCache.get(abs);
  };

  const violations = [];
  for (const abs of files) {
    const rel = path.relative(root, abs).split(path.sep).join('/');
    const content = readFileSync(abs, 'utf8');
    for (const link of extractLinkEntries(content)) {
      const hashIndex = link.target.indexOf('#');
      const beforeHash = hashIndex === -1 ? link.target : link.target.slice(0, hashIndex);
      const fragment = hashIndex === -1 ? '' : decodeSafe(link.target.slice(hashIndex + 1));
      const clean = decodeSafe(beforeHash.split('?')[0]);
      if (!clean && !fragment) continue;
      const targetAbs = clean ? path.resolve(path.dirname(abs), clean) : abs;
      if (!existsSync(targetAbs)) {
        violations.push({ file: rel, line: link.line, target: link.target });
        continue;
      }
      // 指向 Markdown 文件的锚点（含同页锚点）校验标题/显式锚点是否存在
      if (fragment && /\.md$/i.test(targetAbs) && !anchorsOf(targetAbs).has(fragment)) {
        violations.push({ file: rel, line: link.line, target: link.target, reason: '锚点不存在' });
      }
    }
  }
  return { files: files.size, violations };
}

function readOptionValue(argv, index, arg) {
  const value = argv[index + 1];
  if (value === undefined || value === '' || value.startsWith('--')) throw new Error(`参数 ${arg} 缺少取值`);
  return value;
}

function parseArgs(argv) {
  const options = { root: path.resolve(SCRIPT_DIR, '..'), configPath: null, roots: null, max: 50, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--root') {
      options.root = path.resolve(readOptionValue(argv, i, arg));
      i += 1;
    } else if (arg === '--config') {
      options.configPath = path.resolve(readOptionValue(argv, i, arg));
      i += 1;
    } else if (arg === '--roots') {
      const roots = readOptionValue(argv, i, arg).split(',').map((item) => item.trim()).filter(Boolean);
      if (roots.length === 0) throw new Error('参数 --roots 需要逗号分隔的非空路径');
      options.roots = roots;
      i += 1;
    } else if (arg === '--max') {
      const raw = readOptionValue(argv, i, arg);
      options.max = Number(raw);
      if (!Number.isInteger(options.max) || options.max < 1) throw new Error(`参数 --max 需要正整数（收到 "${raw}"）`);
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
    console.log('用法：node scripts/check-doc-links.mjs [--root <dir>] [--config <file>] [--roots <a,b,c>] [--max <n>]');
    return;
  }
  let config = null;
  const configPath = options.configPath ?? path.join(options.root, 'ai-eng.config.json');
  if (existsSync(configPath)) {
    try {
      config = JSON.parse(readFileSync(configPath, 'utf8'));
    } catch (err) {
      console.error(`无法解析 ${configPath}：${err.message}`);
      process.exit(2);
    }
  }
  const { files, violations } = runCheck({ root: options.root, config, roots: options.roots });
  if (violations.length === 0) {
    console.log(`文档引用检查通过：扫描 ${files} 个 Markdown 文件，0 处失效引用。`);
    return;
  }
  console.error(`文档引用检查未通过：扫描 ${files} 个文件，${violations.length} 处失效引用：`);
  for (const v of violations.slice(0, options.max)) {
    console.error(`  ${v.file}:${v.line} → ${v.target}${v.reason ? `（${v.reason}）` : ''}`);
  }
  if (violations.length > options.max) console.error(`  …其余 ${violations.length - options.max} 处省略`);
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
