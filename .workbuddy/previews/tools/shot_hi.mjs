// 为 8 套样稿截取 2x 高分图：登录页、首页、整版长图
// 用法：node tools/shot_hi.mjs
import { spawn } from 'node:child_process';
import { writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const manifest = JSON.parse(readFileSync(path.join(root, 'manifest.json'), 'utf8'));
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const port = 9841;
mkdirSync(path.join(root, 'hi-res'), { recursive: true });

const chrome = spawn(CHROME, [
  '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-gpu-sandbox',
  '--in-process-gpu', '--hide-scrollbars', '--no-first-run',
  `--remote-debugging-port=${port}`, `--user-data-dir=/tmp/ol-cdp-hi8`,
  'about:blank',
], { stdio: 'ignore' });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 1000, deviceScaleFactor: 2, mobile: false });

  for (const m of manifest) {
    const url = 'file://' + path.join(root, m.file);
    await send('Page.navigate', { url });
    await sleep(1100);
    const base = `${m.idx}-${m.pinyin}`;

    // 登录页 / 首页：按元素边界裁切
    for (const key of ['login', 'home']) {
      const ev = await send('Runtime.evaluate', {
        expression: `(() => { const el = document.getElementById('${key}'); const r = el.getBoundingClientRect(); return JSON.stringify({ x: r.left + window.scrollX, y: r.top + window.scrollY, w: r.width, h: r.height }); })()`,
        returnByValue: true,
      });
      const rect = JSON.parse(ev.result.result.value);
      const shot = await send('Page.captureScreenshot', {
        format: 'png', captureBeyondViewport: true,
        clip: { x: rect.x, y: rect.y, width: rect.w, height: rect.h, scale: 1 },
      });
      writeFileSync(path.join(root, 'hi-res', `${base}-${key}.png`), Buffer.from(shot.result.data, 'base64'));
      console.log(base, key, `${Math.round(rect.w)}x${Math.round(rect.h)} css`);
    }

    // 整版长图：整页（说明页头 + 登录 + 首页）
    const metrics = await send('Page.getLayoutMetrics');
    const cs = metrics.result.cssContentSize;
    const poster = await send('Page.captureScreenshot', {
      format: 'png', captureBeyondViewport: true,
      clip: { x: 0, y: 0, width: cs.width, height: cs.height, scale: 1 },
    });
    writeFileSync(path.join(root, 'hi-res', `${base}-poster.png`), Buffer.from(poster.result.data, 'base64'));
    console.log(base, 'poster', `${Math.round(cs.width)}x${Math.round(cs.height)} css`);
  }
} catch (err) {
  console.error(err);
  process.exitCode = 1;
} finally {
  chrome.kill('SIGKILL');
}
