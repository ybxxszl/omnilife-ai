// 先把 tools/make_boards.py 生成的 tools/_boards/*.html 截成 2x 对比图：compare/compare-*.png
// 用法：python3 tools/make_boards.py && node tools/shot_boards.mjs
import { spawn } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const port = 9852;
mkdirSync(path.join(root, 'compare'), { recursive: true });
const chrome = spawn(CHROME, [
  '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-gpu-sandbox',
  '--in-process-gpu', '--hide-scrollbars', '--no-first-run',
  `--remote-debugging-port=${port}`, `--user-data-dir=/tmp/ol-cdp-boards8`,
  'about:blank',
], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const jobs = [
  ['_boards/compare-all.html', 'compare/compare-all.png'],
  ['_boards/compare-login.html', 'compare/compare-login.png'],
  ['_boards/compare-home.html', 'compare/compare-home.png'],
];

try {
  let wsUrl;
  for (let i = 0; i < 60; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      wsUrl = list.find((t) => t.type === 'page')?.webSocketDebuggerUrl;
      if (wsUrl) break;
    } catch {}
    await sleep(150);
  }
  if (!wsUrl) throw new Error('CDP not ready');
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0;
  const pending = new Map();
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  };
  const send = (method, params = {}) => new Promise((res) => {
    const mid = ++id; pending.set(mid, res);
    ws.send(JSON.stringify({ id: mid, method, params }));
  });
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1640, height: 1100, deviceScaleFactor: 2, mobile: false });

  for (const [file, out] of jobs) {
    await send('Page.navigate', { url: 'file://' + path.join(here, file) });
    await sleep(1300);
    // 等所有图片解码完成
    await send('Runtime.evaluate', {
      expression: `(async () => { await Promise.all([...document.images].map(i => i.complete ? Promise.resolve() : new Promise(r => { i.onload = r; i.onerror = r; }))); await document.fonts.ready; return document.images.length; })()`,
      awaitPromise: true,
      returnByValue: true,
    });
    const ev = await send('Runtime.evaluate', {
      expression: `(() => { const b = document.getElementById('board'); const r = b.getBoundingClientRect(); return JSON.stringify({ x: r.left + window.scrollX, y: r.top + window.scrollY, w: r.width, h: r.height }); })()`,
      returnByValue: true,
    });
    const rect = JSON.parse(ev.result.result.value);
    const shot = await send('Page.captureScreenshot', {
      format: 'png', captureBeyondViewport: true,
      clip: { x: rect.x, y: rect.y, width: rect.w, height: rect.h, scale: 1 },
    });
    writeFileSync(path.join(root, out), Buffer.from(shot.result.data, 'base64'));
    console.log('saved', out, `${Math.round(rect.w)}x${Math.round(rect.h)} css`);
  }
} catch (err) {
  console.error(err);
  process.exitCode = 1;
} finally {
  chrome.kill('SIGKILL');
}
