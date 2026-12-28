# -*- coding: utf-8 -*-
"""生成索引页 index.html（暖柿风格，卡片可放大查看样稿）。"""
import json
import pathlib

ROOT_DIR = pathlib.Path(__file__).resolve().parent.parent
M = json.loads((ROOT_DIR / 'manifest.json').read_text(encoding='utf-8'))
by_pos = {(m['row'], m['col']): m for m in M}
PAL_ORDER = ['ink', 'persimmon', 'sage', 'night']
PAL = {}
for m in M:
    PAL.setdefault(m['palette'], dict(cn=m['paletteCn'], bg=m['bg'], lum=m['lum'], swatches=m['swatches']))

def swatches(m):
    return ''.join(f'<span class="sw" style="background:{s["hex"]}" title="{s["hex"]} {s["name"]}"></span>' for s in m['swatches'])

def card(m):
    return f'''      <article class="card" tabindex="0" data-file="{m['file']}" data-name="{m['name']} · {m['layoutCn']}排版 × {m['paletteCn']}配色" data-poster="{m['poster']}">
        <div class="card-top">
          <span class="idx">{m['idx']}</span>
          <div class="name-wrap">
            <h3>{m['name']}</h3>
            <p class="meaning">{m['meaning']}</p>
          </div>
          <span class="py mono">{m['pinyin'].upper()}</span>
        </div>
        <div class="card-meta">
          <span class="chip">{m['layoutCn']}排版 × {m['paletteCn']}配色</span>
          <span class="hex mono">{m['bg'].upper()} · L {round(m['lum']*100)}</span>
          <span class="sws">{swatches(m)}</span>
        </div>
        <div class="shots">
          <div class="shot"><span class="cap mono">登录页</span><div class="img"><img loading="lazy" src="{m['login']}" alt="{m['name']} 登录页"></div></div>
          <div class="shot"><span class="cap mono">首页</span><div class="img"><img loading="lazy" src="{m['home']}" alt="{m['name']} 首页"></div></div>
        </div>
        <div class="actions">
          <button class="zoom" type="button">放大查看 <span aria-hidden="true">→</span></button>
          <a class="link" href="{m['file']}" target="_blank" rel="noopener">HTML 样稿 ↗</a>
          <a class="link" href="{m['poster']}" target="_blank" rel="noopener">2x 大图 ↗</a>
        </div>
      </article>'''

def section(row, ordn, cn, en, geom):
    cards = '\n'.join(card(by_pos[(row, c)]) for c in range(1, 5))
    return f'''  <section class="layout-sec">
    <div class="sec-head">
      <span class="rord mono">{ordn}</span>
      <h2>{cn} <em>{en}</em></h2>
      <span class="sec-geom">{geom}</span>
      <span class="sec-arrow mono">配色由浅到深 →</span>
    </div>
    <div class="grid4">
{cards}
    </div>
  </section>'''

pal_heads = ''
for pk in PAL_ORDER:
    p = PAL[pk]
    sws = ''.join(f'<span class="sw" style="background:{s["hex"]}" title="{s["hex"]} {s["name"]}"></span>' for s in p['swatches'])
    pal_heads += f'''        <th>
          <div class="ph"><span class="sw big" style="background:{p['bg']}"></span><b>{p['cn']}配色</b><span class="ph-hex mono">{p['bg'].upper()} · L {round(p['lum']*100)}</span></div>
          <div class="ph-sw">{sws}</div>
        </th>
'''

name_rows = ''
for row, cn in [(1, '夜航排版 <em>玻璃卡</em>'), (2, '墨青排版 <em>纸面细线</em>')]:
    cells = ''
    for c in range(1, 5):
        m = by_pos[(row, c)]
        cells += f'<td><a href="{m["file"]}" target="_blank" rel="noopener"><span class="tidx mono">{m["idx"]}</span><b>{m["name"]}</b><small>{m["meaning"]}</small></a></td>'
    name_rows += f'<tr><th scope="row">{cn}</th>{cells}</tr>\n'

HTML = f'''<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>八套视觉方案 · 暖柿字体版</title>
<style>
  :root {{
    --paper: #f4f1ea;
    --paper-2: #ece6da;
    --card: #fffdf8;
    --ink: #1b1a17;
    --ink-2: #47423a;
    --muted: #6b655b;
    --faint: #a29a8c;
    --line: rgba(27, 26, 23, .14);
    --line-soft: rgba(27, 26, 23, .08);
    --accent: #c2451f;
    --accent-text: #a43815;
    --accent-soft: rgba(194, 69, 31, .08);
    --sans: "PingFang SC", "Hiragino Sans GB", "Noto Sans SC", "Microsoft YaHei", "Segoe UI", system-ui, -apple-system, sans-serif;
    --mono: ui-monospace, "SF Mono", "JetBrains Mono", Menlo, Consolas, monospace;
  }}
  * {{ box-sizing: border-box; margin: 0; padding: 0; }}
  html {{ scrollbar-color: rgba(27, 26, 23, .28) transparent; }}
  body {{
    font-family: var(--sans);
    color: var(--ink);
    background:
      radial-gradient(64rem 36rem at 100% -4%, rgba(194, 69, 31, .08), transparent 62%),
      radial-gradient(52rem 32rem at 0% 104%, rgba(13, 107, 86, .06), transparent 60%),
      var(--paper);
    -webkit-font-smoothing: antialiased;
    padding: clamp(20px, 3.4vw, 48px) clamp(16px, 4vw, 56px) 64px;
  }}
  .wrap {{ max-width: 1480px; margin: 0 auto; }}
  .mono {{ font-family: var(--mono); }}
  a {{ color: inherit; }}
  :focus-visible {{ outline: 2px solid var(--accent); outline-offset: 2px; border-radius: 6px; }}

  /* 头部 */
  .hero {{ display: flex; align-items: flex-end; justify-content: space-between; gap: 36px; flex-wrap: wrap; padding-bottom: 26px; border-bottom: 1px solid var(--line); }}
  .eyebrow {{ font-family: var(--mono); font-size: 11px; letter-spacing: .18em; text-transform: uppercase; color: var(--accent); }}
  h1 {{ margin-top: 14px; font-size: clamp(34px, 4.4vw, 54px); font-weight: 700; letter-spacing: -0.035em; line-height: 1.06; }}
  .sub {{ margin-top: 14px; max-width: 46rem; font-size: 14px; line-height: 1.8; color: var(--muted); }}
  .sub b {{ color: var(--ink-2); font-weight: 600; }}
  .hero-actions {{ display: flex; gap: 10px; flex-wrap: wrap; }}
  .btn {{
    display: inline-flex; align-items: center; gap: 8px; height: 40px; padding: 0 16px;
    border-radius: 999px; border: 1px solid var(--line); background: var(--card);
    font-size: 12.5px; font-weight: 500; color: var(--ink-2); text-decoration: none; cursor: pointer; white-space: nowrap;
    transition: border-color .16s, color .16s, transform .16s, background .16s;
  }}
  .btn:hover {{ border-color: var(--accent); color: var(--accent-text); transform: translateY(-1px); }}
  .btn.primary {{ background: var(--ink); border-color: var(--ink); color: #fff8f3; }}
  .btn.primary:hover {{ background: var(--accent); border-color: var(--accent); color: #fff8f3; }}

  /* 命名规则 + 亮度条 */
  .meta-row {{ display: grid; grid-template-columns: 1.05fr .95fr; gap: 18px; margin-top: 22px; }}
  .panel {{ padding: 16px 18px; border: 1px solid var(--line); border-radius: 14px; background: rgba(255, 253, 248, .7); }}
  .panel h4 {{ font-family: var(--mono); font-size: 10.5px; font-weight: 500; letter-spacing: .16em; text-transform: uppercase; color: var(--muted); margin-bottom: 9px; }}
  .panel p {{ font-size: 13px; line-height: 1.9; color: var(--ink-2); }}
  .panel p b {{ font-weight: 700; color: var(--ink); }}
  .panel p .slash {{ color: var(--faint); margin: 0 4px; }}
  .tags {{ display: flex; gap: 6px; flex-wrap: wrap; margin-top: 10px; }}
  .tags span {{ font-family: var(--mono); font-size: 10.5px; padding: 4px 8px; border: 1px solid var(--line); border-radius: 999px; color: var(--ink-2); background: var(--card); }}
  .grad-wrap {{ display: flex; flex-direction: column; justify-content: center; gap: 8px; }}
  .grad {{ height: 10px; border-radius: 999px; background: linear-gradient(90deg, #f6f4ee 0%, #f4f1ea 28%, #eef0e6 48%, #8f9a94 64%, #2b3350 79%, #060810 100%); border: 1px solid var(--line); }}
  .grad-ends {{ display: flex; justify-content: space-between; font-family: var(--mono); font-size: 10px; color: var(--muted); letter-spacing: .06em; }}
  .grad-note {{ font-size: 12px; color: var(--muted); line-height: 1.7; }}

  /* 分区 */
  .layout-sec {{ margin-top: 40px; }}
  .sec-head {{ display: flex; align-items: baseline; gap: 12px; flex-wrap: wrap; padding: 0 2px 12px; border-bottom: 1px solid var(--line-soft); margin-bottom: 16px; }}
  .rord {{ font-size: 10.5px; letter-spacing: .12em; color: var(--accent); }}
  .sec-head h2 {{ font-size: clamp(20px, 2.2vw, 26px); font-weight: 700; letter-spacing: -0.03em; }}
  .sec-head h2 em {{ font-style: normal; font-weight: 500; font-size: 12.5px; letter-spacing: 0; color: var(--muted); margin-left: 4px; }}
  .sec-geom {{ font-size: 12px; color: var(--muted); }}
  .sec-arrow {{ margin-left: auto; font-size: 10px; letter-spacing: .08em; color: var(--muted); }}

  .grid4 {{ display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 18px; }}
  .card {{
    display: flex; flex-direction: column; padding: 18px 18px 16px; border-radius: 18px;
    border: 1px solid var(--line); background: var(--card);
    box-shadow: 0 1px 2px rgba(27, 26, 23, .04), 0 20px 40px -34px rgba(27, 26, 23, .4);
    cursor: pointer; transition: transform .18s ease, box-shadow .18s ease, border-color .18s ease;
  }}
  .card:hover {{ transform: translateY(-3px); border-color: rgba(194, 69, 31, .3); box-shadow: 0 2px 4px rgba(27, 26, 23, .04), 0 26px 46px -30px rgba(27, 26, 23, .42); }}
  .card-top {{ display: flex; align-items: flex-start; gap: 10px; }}
  .idx {{ font-family: var(--mono); font-size: 12px; font-weight: 600; letter-spacing: .04em; color: var(--accent); padding-top: 6px; }}
  .card h3 {{ font-size: clamp(26px, 2.2vw, 32px); font-weight: 700; letter-spacing: -0.035em; line-height: 1.04; }}
  .meaning {{ margin-top: 5px; font-size: 12px; color: var(--muted); line-height: 1.4; }}
  .py {{ margin-left: auto; font-size: 9.5px; letter-spacing: .1em; color: var(--faint); padding-top: 8px; }}
  .card-meta {{ display: flex; align-items: center; flex-wrap: wrap; gap: 8px; margin-top: 13px; }}
  .chip {{ display: inline-flex; align-items: center; padding: 4px 9px; border-radius: 999px; background: var(--accent-soft); border: 1px solid rgba(194, 69, 31, .16); font-size: 11px; color: var(--accent-text); font-weight: 500; }}
  .hex {{ font-size: 9.5px; letter-spacing: .05em; color: var(--muted); }}
  .sws {{ display: inline-flex; gap: 4px; margin-left: auto; }}
  .sw {{ display: inline-block; width: 10px; height: 10px; border-radius: 50%; border: 1px solid rgba(27, 26, 23, .2); }}
  .sw.big {{ width: 20px; height: 20px; }}
  .shots {{ display: grid; gap: 12px; margin-top: 14px; }}
  .shot .cap {{ display: block; font-size: 9.5px; letter-spacing: .14em; text-transform: uppercase; color: var(--muted); margin-bottom: 6px; }}
  .shot .img {{ border-radius: 10px; overflow: hidden; border: 1px solid var(--line); background: #e9e4d9; }}
  .shot img {{ display: block; width: 100%; height: auto; }}
  .actions {{ display: flex; align-items: center; gap: 12px; flex-wrap: wrap; margin-top: 16px; padding-top: 14px; border-top: 1px solid var(--line-soft); }}
  .zoom {{
    display: inline-flex; align-items: center; gap: 6px; height: 34px; padding: 0 14px;
    border: 0; border-radius: 999px; background: var(--ink); color: #fff8f3;
    font: inherit; font-size: 12px; font-weight: 500; cursor: pointer; transition: background .16s, gap .16s;
  }}
  .zoom:hover {{ background: var(--accent); gap: 10px; }}
  .link {{ font-size: 11.5px; color: var(--muted); text-decoration: none; border-bottom: 1px solid var(--line); padding-bottom: 1px; }}
  .link:hover {{ color: var(--accent-text); border-color: var(--accent); }}

  /* 命名速查 */
  .lookup {{ margin-top: 48px; padding-top: 26px; border-top: 1px solid var(--line); }}
  .lookup h2 {{ font-size: clamp(20px, 2.2vw, 26px); font-weight: 700; letter-spacing: -0.03em; }}
  .lookup p {{ margin-top: 8px; font-size: 13px; color: var(--muted); }}
  .table-wrap {{ margin-top: 16px; overflow-x: auto; border: 1px solid var(--line); border-radius: 16px; background: var(--card); }}
  table {{ width: 100%; min-width: 760px; border-collapse: collapse; }}
  th, td {{ text-align: left; padding: 14px 16px; border-bottom: 1px solid var(--line-soft); vertical-align: middle; }}
  thead th {{ background: rgba(236, 230, 218, .5); }}
  tbody tr:last-child th, tbody tr:last-child td {{ border-bottom: 0; }}
  thead th:first-child, tbody th {{ font-size: 12px; color: var(--muted); font-weight: 500; width: 18%; }}
  .ph {{ display: flex; align-items: center; gap: 8px; }}
  .ph b {{ font-size: 13px; font-weight: 700; }}
  .ph-hex {{ font-size: 10px; color: var(--muted); letter-spacing: .04em; }}
  .ph-sw {{ display: flex; gap: 4px; margin-top: 6px; }}
  tbody th em {{ display: block; font-style: normal; font-family: var(--mono); font-size: 10px; letter-spacing: .06em; color: var(--faint); margin-top: 2px; }}
  td a {{ display: inline-flex; align-items: baseline; gap: 8px; flex-wrap: wrap; text-decoration: none; }}
  .tidx {{ font-size: 10.5px; color: var(--accent); font-weight: 600; }}
  td b {{ font-size: 18px; font-weight: 700; letter-spacing: -0.03em; }}
  td small {{ font-size: 11px; color: var(--muted); }}
  td a:hover b {{ color: var(--accent-text); }}

  .foot {{ margin-top: 34px; display: flex; justify-content: space-between; gap: 16px; flex-wrap: wrap; font-size: 11.5px; color: var(--muted); }}

  /* 弹层 */
  .modal[hidden] {{ display: none; }}
  .modal {{ position: fixed; inset: 0; z-index: 50; display: grid; place-items: center; }}
  .modal-backdrop {{ position: absolute; inset: 0; background: rgba(15, 14, 12, .58); backdrop-filter: blur(4px); }}
  .modal-panel {{ position: relative; width: min(1420px, 94vw); height: min(92vh, 980px); display: flex; flex-direction: column; border-radius: 18px; overflow: hidden; background: var(--paper); border: 1px solid rgba(255, 255, 255, .16); box-shadow: 0 50px 120px -40px rgba(0, 0, 0, .6); }}
  .modal-bar {{ display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 12px 16px; background: var(--card); border-bottom: 1px solid var(--line); }}
  .modal-bar h3 {{ font-size: 14px; font-weight: 700; letter-spacing: -0.01em; }}
  .modal-bar nav {{ display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }}
  .modal-bar a {{ font-size: 11.5px; color: var(--muted); text-decoration: none; border-bottom: 1px solid var(--line); padding-bottom: 1px; }}
  .modal-bar a:hover {{ color: var(--accent-text); border-color: var(--accent); }}
  .modal-close {{ height: 32px; padding: 0 12px; border-radius: 999px; border: 1px solid var(--line); background: transparent; font: inherit; font-size: 12px; color: var(--ink-2); cursor: pointer; }}
  .modal-close:hover {{ border-color: var(--accent); color: var(--accent-text); }}
  .modal-panel iframe {{ flex: 1; width: 100%; border: 0; background: var(--paper); }}
  body.locked {{ overflow: hidden; }}

  @media (max-width: 1180px) {{
    .grid4 {{ grid-template-columns: repeat(2, minmax(0, 1fr)); }}
    .meta-row {{ grid-template-columns: 1fr; }}
  }}
  @media (max-width: 640px) {{
    .grid4 {{ grid-template-columns: 1fr; }}
    .sec-arrow {{ display: none; }}
    .hero-actions {{ width: 100%; }}
    .btn {{ padding: 0 13px; font-size: 12px; }}
    .modal-panel {{ width: 100vw; height: 100vh; height: 100dvh; border-radius: 0; }}
    .modal-bar {{ flex-direction: column; align-items: flex-start; }}
  }}
  @media (prefers-reduced-motion: reduce) {{
    * {{ transition-duration: .001ms !important; animation-duration: .001ms !important; }}
  }}
</style>
</head>
<body>
<div class="wrap">
  <header class="hero">
    <div>
      <p class="eyebrow">OmniLife AI · Visual Exploration · 暖柿字体版</p>
      <h1>八套视觉方案</h1>
      <p class="sub">2 种排版 × 4 套配色，<b>全部改用暖柿的字体体系</b>（PingFang SC 无衬线 + 等宽标签）。每行从左到右按配色由浅到深排列，同一列上下共享同一套配色；点击任意卡片可放大查看完整样稿。</p>
    </div>
    <div class="hero-actions">
      <a class="btn primary" href="compare/compare-all.png" target="_blank" rel="noopener">对比总览 · 2x 大图 ↗</a>
      <a class="btn" href="compare/compare-login.png" target="_blank" rel="noopener">登录页对比 ↗</a>
      <a class="btn" href="compare/compare-home.png" target="_blank" rel="noopener">首页对比 ↗</a>
    </div>
  </header>

  <div class="meta-row">
    <div class="panel">
      <h4>命名规则</h4>
      <p><b>首字点配色</b>　青 <span class="slash">/</span> 朱 <span class="slash">/</span> 苔 <span class="slash">/</span> 夜　　<b>次字点排版</b>　岚 霞 露 泊 <span class="slash">=</span> 夜航排版（玻璃卡）；简 笺 痕 读 <span class="slash">=</span> 墨青排版（纸面细线）</p>
      <div class="tags"><span>01 青岚</span><span>02 朱霞</span><span>03 苔露</span><span>04 夜泊</span><span>05 青简</span><span>06 朱笺</span><span>07 苔痕</span><span>08 夜读</span></div>
    </div>
    <div class="panel grad-wrap">
      <h4>配色由浅到深 · 底色相对亮度</h4>
      <div class="grad"></div>
      <div class="grad-ends"><span>浅 · 墨青 L90</span><span>暖柿 L88</span><span>苔原 L86</span><span>夜航 L0 · 深</span></div>
      <p class="grad-note">亮度为 WCAG 相对亮度实测值（0–100）。同一配色内先排夜航排版、再排墨青排版。</p>
    </div>
  </div>

{section(1, '第一行 · 01–04', '夜航排版', 'Dark Glass', '居中玻璃卡 · 极光柔光 · 渐变按钮')}
{section(2, '第二行 · 05–08', '墨青排版', 'Editorial Ink', '无卡片 · 直角细线 · 下划线输入 · 纸面点阵')}

  <section class="lookup">
    <h2>命名速查</h2>
    <p>横轴配色、纵轴排版。点击任一名称可打开对应样稿。</p>
    <div class="table-wrap">
      <table>
        <thead>
          <tr><th scope="col">排版 \\ 配色</th>{pal_heads}          </tr>
        </thead>
        <tbody>
          {name_rows}        </tbody>
      </table>
    </div>
  </section>

  <footer class="foot">
    <span>全部资产位于 .workbuddy/previews/ ｜ 高清单页 2360px 宽 · 整版长图 2560px 宽 · 对比图 3280px 宽（均为 2x）</span>
    <span>OmniLife AI · 仓库源码未改动</span>
  </footer>
</div>

<div class="modal" id="modal" hidden>
  <div class="modal-backdrop" data-close></div>
  <div class="modal-panel" role="dialog" aria-modal="true" aria-labelledby="modalTitle">
    <div class="modal-bar">
      <h3 id="modalTitle">样稿预览</h3>
      <nav>
        <a id="modalRaw" href="#" target="_blank" rel="noopener">新窗口打开 HTML ↗</a>
        <a id="modalPoster" href="#" target="_blank" rel="noopener">打开 2x 整版大图 ↗</a>
        <button class="modal-close" id="modalClose" type="button">关闭 ✕</button>
      </nav>
    </div>
    <iframe id="modalFrame" title="样稿预览" loading="lazy"></iframe>
  </div>
</div>

<script>
  const modal = document.getElementById('modal');
  const frame = document.getElementById('modalFrame');
  const titleEl = document.getElementById('modalTitle');
  const rawEl = document.getElementById('modalRaw');
  const posterEl = document.getElementById('modalPoster');
  const closeBtn = document.getElementById('modalClose');
  let lastFocus = null;

  function openModal(card) {{
    lastFocus = document.activeElement;
    titleEl.textContent = card.dataset.name;
    frame.src = card.dataset.file;
    rawEl.href = card.dataset.file;
    posterEl.href = card.dataset.poster;
    modal.hidden = false;
    document.body.classList.add('locked');
    closeBtn.focus();
  }}
  function closeModal() {{
    modal.hidden = true;
    frame.src = 'about:blank';
    document.body.classList.remove('locked');
    if (lastFocus && lastFocus.focus) lastFocus.focus();
  }}

  document.querySelectorAll('.card').forEach((card) => {{
    card.addEventListener('click', (e) => {{
      if (e.target.closest('a')) return;
      openModal(card);
    }});
    card.addEventListener('keydown', (e) => {{
      if (e.target.closest('a')) return;
      if (e.key === 'Enter' || e.key === ' ') {{
        e.preventDefault();
        openModal(card);
      }}
    }});
  }});
  document.querySelectorAll('[data-close]').forEach((el) => el.addEventListener('click', closeModal));
  closeBtn.addEventListener('click', closeModal);
  document.addEventListener('keydown', (e) => {{
    if (e.key === 'Escape' && !modal.hidden) closeModal();
  }});
</script>
</body>
</html>
'''
(ROOT_DIR / 'index.html').write_text(HTML, encoding='utf-8')
print('index.html written', len(HTML))
