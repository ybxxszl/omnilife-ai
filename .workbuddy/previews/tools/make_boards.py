# -*- coding: utf-8 -*-
"""用 manifest.json 生成三张对比图板（HTML，再由 shot_boards.mjs 截成 2x PNG）。"""
import json
import pathlib

TOOLS_DIR = pathlib.Path(__file__).resolve().parent
ROOT_DIR = TOOLS_DIR.parent
BOARDS_DIR = TOOLS_DIR / '_boards'
if not BOARDS_DIR.exists():
    BOARDS_DIR.mkdir(parents=True, exist_ok=True)
M = json.loads((ROOT_DIR / 'manifest.json').read_text(encoding='utf-8'))
by_pos = {(m['row'], m['col']): m for m in M}
PAL_ORDER = ['ink', 'persimmon', 'sage', 'night']
PAL_META = {}
for m in M:
    PAL_META.setdefault(m['palette'], dict(cn=m['paletteCn'], bg=m['bg'], lum=m['lum'], swatches=m['swatches'], dark=m['dark']))

FONT_SANS = '"PingFang SC", "Hiragino Sans GB", "Noto Sans SC", "Microsoft YaHei", "Segoe UI", system-ui, -apple-system, sans-serif'
FONT_MONO = 'ui-monospace, "SF Mono", "JetBrains Mono", Menlo, Consolas, monospace'

BASE_CSS = f"""
  * {{ box-sizing: border-box; margin: 0; padding: 0; }}
  html, body {{ background: #f4f1ea; }}
  body {{
    font-family: {FONT_SANS};
    color: #1b1a17;
    -webkit-font-smoothing: antialiased;
    width: 100%;
    background:
      radial-gradient(60rem 34rem at 100% 0%, rgba(194, 69, 31, .07), transparent 62%),
      radial-gradient(50rem 30rem at 0% 100%, rgba(13, 107, 86, .06), transparent 60%),
      #f4f1ea;
  }}
  .board {{ padding: 52px 56px 60px; }}
  .mono {{ font-family: {FONT_MONO}; }}
  .eyebrow {{ font-family: {FONT_MONO}; font-size: 11px; letter-spacing: .18em; text-transform: uppercase; color: #c2451f; }}
  .head {{ display: flex; align-items: flex-end; justify-content: space-between; gap: 40px; padding-bottom: 26px; border-bottom: 1px solid rgba(27, 26, 23, .16); }}
  .head h1 {{ margin-top: 14px; font-size: 46px; font-weight: 700; letter-spacing: -0.035em; line-height: 1.05; }}
  .head .sub {{ margin-top: 14px; max-width: 52rem; font-size: 14px; line-height: 1.75; color: #6b655b; }}
  .rule {{ flex: none; max-width: 430px; padding: 16px 18px; border: 1px solid rgba(27, 26, 23, .14); border-radius: 14px; background: rgba(255, 253, 248, .72); }}
  .rule p {{ font-size: 12.5px; line-height: 1.8; color: #47423a; }}
  .rule b {{ color: #1b1a17; font-weight: 600; }}
  .rule .pair {{ display: flex; gap: 8px; margin-top: 10px; flex-wrap: wrap; }}
  .rule .pair span {{ font-family: {FONT_MONO}; font-size: 10.5px; letter-spacing: .04em; padding: 4px 8px; border-radius: 999px; border: 1px solid rgba(27, 26, 23, .14); background: #fffdf8; color: #47423a; }}
  .legend {{ display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin-top: 22px; font-size: 12px; color: #6b655b; }}
  .legend .lbl {{ font-family: {FONT_MONO}; font-size: 10.5px; letter-spacing: .14em; text-transform: uppercase; color: #6b655b; margin-right: 4px; }}
  .grad {{ flex: 1; min-width: 220px; height: 8px; border-radius: 999px; background: linear-gradient(90deg, #f6f4ee 0%, #f4f1ea 28%, #eef0e6 48%, #8f9a94 62%, #2b3350 78%, #060810 100%); border: 1px solid rgba(27, 26, 23, .12); }}
  .grad-ends {{ display: flex; justify-content: space-between; font-family: {FONT_MONO}; font-size: 10px; color: #6b655b; letter-spacing: .08em; margin-top: 4px; }}
  .sw {{ display: inline-block; width: 12px; height: 12px; border-radius: 50%; border: 1px solid rgba(27, 26, 23, .22); vertical-align: -1px; }}
"""

def swatches_html(m):
    return ''.join(f'<span class="sw" style="background:{s["hex"]}" title="{s["hex"]} {s["name"]}"></span>' for s in m['swatches'])

# ---------------------------------------------------------------- 总览矩阵
def card_all(m):
    dark = ' on-dark' if m['dark'] else ''
    return f"""
      <article class="card{dark}">
        <div class="card-top">
          <span class="idx">{m['idx']}</span>
          <div class="name-wrap">
            <h3>{m['name']}</h3>
            <p class="meaning">{m['meaning']}</p>
          </div>
          <span class="py">{m['pinyin'].upper()}</span>
        </div>
        <div class="combo"><b>{m['layoutCn']}排版</b><span>×</span><b>{m['paletteCn']}配色</b></div>
        <div class="shots">
          <div class="shot"><span class="cap mono">登录页</span><div class="img"><img src="../../hi-res/{m['idx']}-{m['pinyin']}-login.png" alt="{m['name']} 登录页"></div></div>
          <div class="shot"><span class="cap mono">首页</span><div class="img"><img src="../../hi-res/{m['idx']}-{m['pinyin']}-home.png" alt="{m['name']} 首页"></div></div>
        </div>
      </article>"""

def palette_head(pk):
    p = PAL_META[pk]
    return f"""
        <div class="phead">
          <span class="sw big" style="background:{p['bg']}"></span>
          <div>
            <b>{p['cn']}配色</b>
            <span class="mono hex">{p['bg'].upper()} · L {round(p['lum']*100)}</span>
          </div>
          <div class="sws">{swatches_html(dict(swatches=p['swatches']))}</div>
        </div>"""

row_defs = [
    (1, '夜航排版', 'Dark Glass', '居中玻璃卡 · 极光柔光 · 渐变按钮', '第一行'),
    (2, '墨青排版', 'Editorial Ink', '无卡片 · 直角细线 · 下划线输入 · 纸面点阵', '第二行'),
]

rows_html = ''
for r, cn, en, geom, ordn in row_defs:
    cells = ''.join(card_all(by_pos[(r, c)]) for c in range(1, 5))
    rows_html += f"""
    <section class="row">
      <div class="rowhead">
        <span class="rord">{ordn}</span>
        <h2>{cn} <em>{en}</em></h2>
        <span class="rgeom">{geom}</span>
        <span class="rarrow">配色由浅到深 →</span>
      </div>
      <div class="grid4">{cells}</div>
    </section>"""

ALL_CSS = BASE_CSS + """
  .matrix { margin-top: 30px; }
  .colheads { display: grid; grid-template-columns: 132px repeat(4, 1fr); gap: 18px; align-items: end; margin-bottom: 14px; }
  .colheads .spacer { font-family: ui-monospace, "SF Mono", Menlo, monospace; font-size: 10px; letter-spacing: .16em; text-transform: uppercase; color: #6b655b; padding-bottom: 8px; }
  .phead { display: flex; align-items: center; gap: 10px; padding: 10px 14px; border: 1px solid rgba(27, 26, 23, .13); border-radius: 12px; background: rgba(255, 253, 248, .78); }
  .phead .big { width: 22px; height: 22px; flex: none; }
  .phead b { display: block; font-size: 14px; font-weight: 700; letter-spacing: -0.01em; }
  .phead .hex { display: block; margin-top: 2px; font-size: 9.5px; letter-spacing: .06em; color: #6b655b; }
  .phead .sws { margin-left: auto; display: flex; gap: 4px; }
  .phead .sw { width: 9px; height: 9px; border-radius: 50%; border: 1px solid rgba(27, 26, 23, .18); }
  .row { margin-top: 24px; }
  .rowhead { display: flex; align-items: baseline; gap: 12px; padding: 0 2px 12px; }
  .rord { font-family: ui-monospace, "SF Mono", Menlo, monospace; font-size: 10.5px; letter-spacing: .12em; color: #c2451f; }
  .rowhead h2 { font-size: 22px; font-weight: 700; letter-spacing: -0.025em; }
  .rowhead h2 em { font-style: normal; font-weight: 500; font-size: 13px; letter-spacing: 0; color: #6b655b; margin-left: 4px; }
  .rgeom { font-size: 12px; color: #6b655b; }
  .rarrow { margin-left: auto; font-family: ui-monospace, "SF Mono", Menlo, monospace; font-size: 10px; letter-spacing: .08em; color: #6b655b; }
  .grid4 { display: grid; grid-template-columns: repeat(4, 1fr); gap: 18px; }
  .card { padding: 16px 16px 18px; border-radius: 16px; border: 1px solid rgba(27, 26, 23, .12); background: #fffdf8; box-shadow: 0 1px 2px rgba(27, 26, 23, .04), 0 18px 36px -30px rgba(27, 26, 23, .35); }
  .card-top { display: flex; align-items: flex-start; gap: 10px; }
  .card .idx { font-family: ui-monospace, "SF Mono", Menlo, monospace; font-size: 12px; font-weight: 600; letter-spacing: .04em; color: #c2451f; padding-top: 6px; }
  .card h3 { font-size: 30px; font-weight: 700; letter-spacing: -0.035em; line-height: 1.05; }
  .card .meaning { margin-top: 4px; font-size: 11.5px; color: #6b655b; line-height: 1.4; }
  .card .py { margin-left: auto; font-family: ui-monospace, "SF Mono", Menlo, monospace; font-size: 9.5px; letter-spacing: .1em; color: #a29a8c; padding-top: 8px; }
  .combo { display: inline-flex; align-items: center; gap: 6px; margin-top: 12px; padding: 4px 9px; border-radius: 999px; background: rgba(194, 69, 31, .07); border: 1px solid rgba(194, 69, 31, .16); font-size: 11px; color: #a43815; }
  .combo span { color: #c9a091; }
  .combo b { font-weight: 600; }
  .shots { margin-top: 14px; display: grid; gap: 12px; }
  .shot .cap { display: block; font-size: 9.5px; letter-spacing: .14em; text-transform: uppercase; color: #6b655b; margin-bottom: 6px; }
  .shot .img { border-radius: 10px; overflow: hidden; border: 1px solid rgba(27, 26, 23, .14); background: #e9e4d9; }
  .shot img { display: block; width: 100%; height: auto; }
"""

ALL_HTML = f"""<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>八套视觉方案 · 对比总览</title>
<style>{ALL_CSS}</style>
</head>
<body>
<div class="board" id="board">
  <header class="head">
    <div>
      <p class="eyebrow">OmniLife AI · Visual Exploration · 暖柿字体版</p>
      <h1>八套视觉方案 · 由浅到深</h1>
      <p class="sub">2 种排版 × 4 套配色，全部采用暖柿的无衬线 + 等宽字体体系。每行从左到右按底色相对亮度由浅到深排列；同一列上下两套共用同一套配色，只换排版。</p>
    </div>
    <aside class="rule">
      <p><b>命名规则</b>　首字点配色：<b>青</b> · <b>朱</b> · <b>苔</b> · <b>夜</b>；次字点排版：<b>岚 霞 露 泊</b>＝玻璃卡，<b>简 笺 痕 读</b>＝纸面细线。</p>
      <div class="pair"><span>#F6F4EE L90</span><span>#F4F1EA L88</span><span>#EEF0E6 L86</span><span>#060810 L0</span></div>
    </aside>
  </header>

  <div class="legend">
    <span class="lbl">底色亮度</span>
    <span>浅</span>
    <div class="grad"></div>
    <span>深</span>
  </div>

  <div class="matrix">
    <div class="colheads">
      <span class="spacer">配色 / 排版</span>
      {''.join(palette_head(pk) for pk in PAL_ORDER)}
    </div>
    {rows_html}
  </div>
</div>
</body>
</html>"""
(BOARDS_DIR / 'compare-all.html').write_text(ALL_HTML, encoding='utf-8')

# ---------------------------------------------------------------- 登录 / 首页 逐套对比
def detail_board(kind, title, sub, out):
    cap = '登录页 /login' if kind == 'login' else '首页 /'
    rows = ''
    for i, pk in enumerate(PAL_ORDER, start=1):
        p = PAL_META[pk]
        cells = ''
        for lk_row, lk_cn, lk_en in [(1, '夜航排版', 'Dark Glass'), (2, '墨青排版', 'Editorial Ink')]:
            m = by_pos[(lk_row, PAL_ORDER.index(pk) + 1)]
            cells += f"""
          <article class="dcell">
            <div class="dhead">
              <span class="didx">{m['idx']}</span>
              <h3>{m['name']}</h3>
              <p class="dcombo"><b>{lk_cn}</b> × <b>{p['cn']}配色</b></p>
              <span class="dmean">{m['meaning']}</span>
            </div>
            <div class="dimg"><img src="../../hi-res/{m['idx']}-{m['pinyin']}-{kind}.png" alt="{m['name']} {cap}"></div>
          </article>"""
        rows += f"""
        <section class="drow">
          <div class="drowhead">
            <span class="dnum">第 {i} 行 · 由浅到深第 {i} 档</span>
            <div class="drowtitle">
              <span class="sw big" style="background:{p['bg']}"></span>
              <h2>{p['cn']}配色</h2>
              <span class="mono dhex">{p['bg'].upper()} · 相对亮度 L {round(p['lum']*100)}</span>
              <span class="dsws">{swatches_html(dict(swatches=p['swatches']))}</span>
            </div>
          </div>
          <div class="dgrid">
            <div class="dcolhead"><b>左</b> 夜航排版 · 居中卡片 / 极光</div>
            <div class="dcolhead"><b>右</b> 墨青排版 · 无卡片 / 纸面细线</div>
            {cells}
          </div>
        </section>"""
    css = BASE_CSS + """
  .drow { margin-top: 30px; }
  .drowhead { display: flex; align-items: baseline; gap: 14px; padding-bottom: 10px; border-bottom: 1px solid rgba(27, 26, 23, .16); margin-bottom: 14px; }
  .dnum { font-family: ui-monospace, "SF Mono", Menlo, monospace; font-size: 10.5px; letter-spacing: .1em; color: #c2451f; }
  .drowtitle { display: flex; align-items: center; gap: 10px; }
  .drowtitle .big { width: 22px; height: 22px; flex: none; }
  .drowtitle h2 { font-size: 22px; font-weight: 700; letter-spacing: -0.025em; }
  .drowtitle .dhex { font-size: 10.5px; letter-spacing: .06em; color: #6b655b; }
  .dsws { display: inline-flex; gap: 5px; margin-left: 4px; }
  .dsws .sw { width: 10px; height: 10px; }
  .dgrid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px 24px; align-items: start; }
  .dcolhead { font-family: ui-monospace, "SF Mono", Menlo, monospace; font-size: 10px; letter-spacing: .1em; text-transform: uppercase; color: #6b655b; padding: 0 2px 2px; }
  .dcolhead b { display: inline-grid; place-items: center; width: 16px; height: 16px; border-radius: 50%; background: #1b1a17; color: #fff8f3; font-size: 9px; font-weight: 600; }
  .dcell { padding: 14px 14px 16px; border-radius: 16px; border: 1px solid rgba(27, 26, 23, .12); background: #fffdf8; box-shadow: 0 1px 2px rgba(27, 26, 23, .04), 0 16px 34px -30px rgba(27, 26, 23, .32); }
  .dhead { display: flex; align-items: baseline; gap: 10px; margin-bottom: 12px; }
  .didx { font-family: ui-monospace, "SF Mono", Menlo, monospace; font-size: 11px; font-weight: 600; letter-spacing: .04em; color: #c2451f; }
  .dhead h3 { font-size: 26px; font-weight: 700; letter-spacing: -0.035em; line-height: 1; }
  .dcombo { font-size: 12px; color: #a43815; }
  .dcombo b { font-weight: 600; }
  .dmean { margin-left: auto; font-size: 11.5px; color: #6b655b; }
  .dimg { border-radius: 11px; overflow: hidden; border: 1px solid rgba(27, 26, 23, .14); background: #e9e4d9; }
  .dimg img { display: block; width: 100%; height: auto; }
"""
    html = f"""<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>{title}</title>
<style>{css}</style>
</head>
<body>
<div class="board" id="board">
  <header class="head">
    <div>
      <p class="eyebrow">OmniLife AI · Visual Exploration · 暖柿字体版</p>
      <h1>{title}</h1>
      <p class="sub">{sub}</p>
    </div>
    <aside class="rule">
      <p><b>读法</b>　从上到下按配色由浅到深（{ ' → '.join(PAL_META[pk]['cn'] for pk in PAL_ORDER) }）；每行左边是夜航排版、右边是墨青排版，同一行共享同一套配色。全部使用暖柿的无衬线 + 等宽字体。</p>
    </aside>
  </header>
  <div class="legend">
    <span class="lbl">底色亮度</span><span>浅</span><div class="grad"></div><span>深</span>
  </div>
  {rows}
</div>
</body>
</html>"""
    pathlib.Path(out).write_text(html, encoding='utf-8')

detail_board('login', '登录页对比 · 八套', '同一个登录页在 4 套配色 × 2 种排版下的样子，全部改用暖柿的无衬线 / 等宽字体；每行由浅到深。', BOARDS_DIR / 'compare-login.html')
detail_board('home', '首页对比 · 八套', '同一个首页在 4 套配色 × 2 种排版下的样子，全部改用暖柿的无衬线 / 等宽字体；每行由浅到深。', BOARDS_DIR / 'compare-home.html')
print('boards written')
