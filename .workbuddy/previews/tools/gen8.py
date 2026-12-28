# -*- coding: utf-8 -*-
"""生成 8 套（夜航排版 / 墨青排版 × 4 套配色）统一使用暖柿字体的样稿。
按底色相对亮度由浅到深排序：墨青 → 暖柿 → 苔原 → 夜航。
配色只改 PALETTES；命名与文案改 COMBOS。"""
import json
import pathlib

TOOLS_DIR = pathlib.Path(__file__).resolve().parent
ROOT_DIR = TOOLS_DIR.parent
TPL_DIR = TOOLS_DIR / 'templates'

def rgba(hexv, a):
    h = hexv.lstrip('#')
    r, g, b = int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16)
    return f"rgba({r}, {g}, {b}, {a})"

def lum(hexv):
    h = hexv.lstrip('#'); c = [int(h[i:i+2], 16) / 255 for i in (0, 2, 4)]
    c = [(v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4) for v in c]
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]

P = {}
P['night'] = dict(
    name='夜航', en='Night', code='02', dark=True,
    page='#05070d', bg='#060810', ink='#eef1ff', ink2='#b7bdda', muted='#7e86a8', faint='#5d6584',
    line=rgba('#ffffff', .12), line_soft=rgba('#ffffff', .07), line_strong=rgba('#ffffff', .22),
    a1='#7c5cff', a2='#22d3ee', a3='#f472b6',
    ui_text='#22d3ee', ink_text='#9b85ff', on_accent='#080b16', ok='#5eead4',
    glass_top=rgba('#ffffff', .085), glass_bottom=rgba('#ffffff', .035),
    glass_1=rgba('#ffffff', .05), glass_2=rgba('#ffffff', .10), inset_hi='.14',
    input_bg=rgba('#070912', .55), input_border=rgba('#ffffff', .14), placeholder='#5d6584',
    focus_border=rgba('#7c5cff', .9), focus_ring=rgba('#7c5cff', .22),
    btn=('#8b6cff', '#38bdf8', '#5eead4'), btn_glow=rgba('#38bdf8', .7),
    num=('#7c5cff', '#22d3ee'), grad=('#a78bfa', '#67e8f9', '#f9a8d4'),
    aurora=('#5b3df5', '#0e7490', '#db2777', '#06b6d4'), aurora_op='.55', span1='.32', span2='.26',
    star_rgb='255, 255, 255', star_alpha='.5', star_op='.28',
    login_tint=rgba('#382a82', .55), home_tint=rgba('#422e96', .50), nav_bg=rgba('#060810', .55),
    frame_shadow=rgba('#000000', .9), card_shadow=rgba('#000000', .8), tile_glow=rgba('#7c5cff', .75),
    hero_blob_op='.45',
    pill_bg=rgba('#22d3ee', .12), pill_border=rgba('#22d3ee', .30), pill_text='#67e8f9', pill_dot='#22d3ee',
    dots_color=rgba('#ffffff', .16), dots_op='.35', chip_bg=rgba('#ffffff', .06),
    btn_bg='#eef1ff', btn_fg='#060810', btn_hover='#7c5cff', btn_hover_fg='#080b16',
    accent='#7c5cff', accent_text='#9b85ff', accent_soft=rgba('#7c5cff', .12), tag_border=rgba('#7c5cff', .40),
    placeholder_ink='#6b7394', swatches=[('#060810', '深空'), ('#7c5cff', '紫'), ('#22d3ee', '青'), ('#f472b6', '粉')],
    note='深空底、极光与紫青点缀',
)
P['ink'] = dict(
    name='墨青', en='Ink', code='01', dark=False,
    page='#dedbd1', bg='#f6f4ee', ink='#14130f', ink2='#44423a', muted='#6f6a5c', faint='#a9a496',
    line=rgba('#14130f', .16), line_soft=rgba('#14130f', .08), line_strong=rgba('#14130f', .45),
    a1='#0d6b56', a2='#3f9a84', a3='#b08c4f',
    ui_text='#0d6b56', ink_text='#0d6b56', on_accent='#f6f4ee', ok='#0b5a48',
    glass_top=rgba('#ffffff', .74), glass_bottom=rgba('#ffffff', .42),
    glass_1=rgba('#ffffff', .45), glass_2=rgba('#ffffff', .72), inset_hi='.55',
    input_bg=rgba('#ffffff', .55), input_border=rgba('#14130f', .18), placeholder='#a9a496',
    focus_border=rgba('#0d6b56', .75), focus_ring=rgba('#0d6b56', .18),
    btn=('#178a70', '#0d6b56', '#0a5946'), btn_glow=rgba('#0d6b56', .42),
    num=('#0d6b56', '#3f9a84'), grad=('#0b5a48', '#0d6b56', '#3f8f7a'),
    aurora=('#6fb5a2', '#cfc099', '#9ccdbe', '#e0d4b4'), aurora_op='.34', span1='.20', span2='.16',
    star_rgb='20, 19, 15', star_alpha='.4', star_op='.12',
    login_tint=rgba('#0d6b56', .10), home_tint=rgba('#0d6b56', .07), nav_bg=rgba('#f6f4ee', .82),
    frame_shadow=rgba('#14130f', .28), card_shadow=rgba('#14130f', .16), tile_glow=rgba('#0d6b56', .35),
    hero_blob_op='.26',
    pill_bg=rgba('#0d6b56', .10), pill_border=rgba('#0d6b56', .26), pill_text='#0b5a48', pill_dot='#0d6b56',
    dots_color=rgba('#14130f', .16), dots_op='.5', chip_bg=rgba('#ffffff', .40),
    btn_bg='#14130f', btn_fg='#f6f4ee', btn_hover='#0d6b56', btn_hover_fg='#f6f4ee',
    accent='#0d6b56', accent_text='#0d6b56', accent_soft=rgba('#0d6b56', .10), tag_border=rgba('#0d6b56', .35),
    placeholder_ink='#a9a496', swatches=[('#f6f4ee', '纸'), ('#14130f', '墨'), ('#0d6b56', '松石绿')],
    note='纸感底、松石绿强调',
)
P['sage'] = dict(
    name='苔原', en='Sage', code='04', dark=False,
    page='#d9ddcd', bg='#eef0e6', ink='#22302a', ink2='#4a5a51', muted='#64746a', faint='#98a398',
    line=rgba('#22302a', .14), line_soft=rgba('#22302a', .08), line_strong=rgba('#22302a', .42),
    a1='#3f6b4a', a2='#79a884', a3='#c57b57',
    ui_text='#3a6245', ink_text='#3a6245', on_accent='#f7f5ea', ok='#2f5238',
    glass_top=rgba('#fbfaf3', .78), glass_bottom=rgba('#fbfaf3', .46),
    glass_1=rgba('#ffffff', .50), glass_2=rgba('#ffffff', .76), inset_hi='.6',
    input_bg=rgba('#ffffff', .58), input_border=rgba('#22302a', .16), placeholder='#98a398',
    focus_border=rgba('#3f6b4a', .70), focus_ring=rgba('#3f6b4a', .18),
    btn=('#5b8f68', '#3f6b4a', '#2f5238'), btn_glow=rgba('#2f5238', .40),
    num=('#3f6b4a', '#79a884'), grad=('#2f5238', '#3f6b4a', '#6f9c78'),
    aurora=('#8fbf98', '#e2c2a8', '#a9d3b2', '#ecd9c4'), aurora_op='.34', span1='.20', span2='.16',
    star_rgb='34, 48, 42', star_alpha='.4', star_op='.12',
    login_tint=rgba('#3f6b4a', .10), home_tint=rgba('#c57b57', .09), nav_bg=rgba('#eef0e6', .82),
    frame_shadow=rgba('#22302a', .28), card_shadow=rgba('#22302a', .16), tile_glow=rgba('#2f5238', .35),
    hero_blob_op='.26',
    pill_bg=rgba('#3f6b4a', .10), pill_border=rgba('#3f6b4a', .26), pill_text='#2f5238', pill_dot='#3f6b4a',
    dots_color=rgba('#22302a', .16), dots_op='.5', chip_bg=rgba('#ffffff', .45),
    btn_bg='#22302a', btn_fg='#f7f5ea', btn_hover='#3f6b4a', btn_hover_fg='#f7f5ea',
    accent='#3f6b4a', accent_text='#3a6245', accent_soft=rgba('#3f6b4a', .10), tag_border=rgba('#3f6b4a', .32),
    placeholder_ink='#98a398', swatches=[('#eef0e6', '亚麻'), ('#22302a', '墨绿'), ('#3f6b4a', '苔绿'), ('#c57b57', '陶土')],
    note='亚麻底、鼠尾草绿与陶土点缀',
)
P['persimmon'] = dict(
    name='暖柿', en='Persimmon', code='05', dark=False,
    page='#dcd6ca', bg='#f4f1ea', ink='#1b1a17', ink2='#47423a', muted='#6b655b', faint='#a29a8c',
    line=rgba('#1b1a17', .14), line_soft=rgba('#1b1a17', .08), line_strong=rgba('#1b1a17', .42),
    a1='#c2451f', a2='#de8a5a', a3='#d9a23f',
    ui_text='#a43815', ink_text='#a43815', on_accent='#fff8f3', ok='#1f7a4d',
    glass_top=rgba('#fffdf8', .82), glass_bottom=rgba('#fffdf8', .50),
    glass_1=rgba('#ffffff', .50), glass_2=rgba('#ffffff', .78), inset_hi='.65',
    input_bg=rgba('#ffffff', .62), input_border=rgba('#1b1a17', .16), placeholder='#a29a8c',
    focus_border=rgba('#c2451f', .80), focus_ring=rgba('#c2451f', .18),
    btn=('#d9633c', '#c2451f', '#a43815'), btn_glow=rgba('#a43815', .40),
    num=('#c2451f', '#de8a5a'), grad=('#a43815', '#c2451f', '#d9744a'),
    aurora=('#e8a07c', '#e6c98f', '#f0b79a', '#e9d3b4'), aurora_op='.36', span1='.20', span2='.16',
    star_rgb='27, 26, 23', star_alpha='.4', star_op='.12',
    login_tint=rgba('#c2451f', .09), home_tint=rgba('#c2451f', .08), nav_bg=rgba('#f4f1ea', .84),
    frame_shadow=rgba('#1b1a17', .26), card_shadow=rgba('#1b1a17', .15), tile_glow=rgba('#a43815', .35),
    hero_blob_op='.26',
    pill_bg=rgba('#c2451f', .09), pill_border=rgba('#c2451f', .24), pill_text='#a43815', pill_dot='#c2451f',
    dots_color=rgba('#1b1a17', .15), dots_op='.5', chip_bg=rgba('#ffffff', .45),
    btn_bg='#1b1a17', btn_fg='#fff8f3', btn_hover='#c2451f', btn_hover_fg='#fff8f3',
    accent='#c2451f', accent_text='#a43815', accent_soft=rgba('#c2451f', .09), tag_border=rgba('#c2451f', .32),
    placeholder_ink='#a29a8c', swatches=[('#f4f1ea', '暖纸'), ('#1b1a17', '墨'), ('#c2451f', '柿红')],
    note='暖纸底、柿红强调',
)

LAYOUTS = {
    'night': dict(tpl='_night.tpl.html', cn='夜航', en='Dark Glass',
                  geom='玻璃拟态 · 居中卡片 · 渐变按钮'),
    'ink':   dict(tpl='_ink.tpl.html',   cn='墨青', en='Editorial Ink',
                  geom='直角细线 · 无卡片 · 下划线输入'),
}

# 命名规则：首字点配色（青 / 朱 / 苔 / 夜），次字点排版（玻璃 → 岚霞露泊；纸面 → 简笺痕读）
COMBOS = [
    # 第一行：夜航排版（玻璃卡）· 列按配色由浅到深：墨青 → 暖柿 → 苔原 → 夜航
    dict(idx='01', name='青岚', pinyin='qinglan', layout='night', palette='ink',
         meaning='墨青的青 + 山间薄雾',
         desc='「青岚」取墨青的青与山间薄雾。夜航版的居中玻璃卡与极光柔光，配上墨青纸白与松石绿；标题、正文、标签统一用暖柿的无衬线体系。'),
    dict(idx='02', name='朱霞', pinyin='zhuxia', layout='night', palette='persimmon',
         meaning='柿红晚霞',
         desc='「朱霞」取柿红晚霞。夜航版的居中玻璃卡与极光，换成暖柿的暖纸、墨色与柿红；标题与正文全部用暖柿的无衬线体系。'),
    dict(idx='03', name='苔露', pinyin='tailu', layout='night', palette='sage',
         meaning='苔叶上的露光',
         desc='「苔露」取苔叶上的露光。夜航版的玻璃卡与极光，换成苔原的亚麻底、苔绿与陶土；字重与字距沿用暖柿标准。'),
    dict(idx='04', name='夜泊', pinyin='yebo', layout='night', palette='night',
         meaning='深夜泊舟',
         desc='「夜泊」取深夜泊舟。夜航版原配的深空底、极光与玻璃卡，字体校准到暖柿的无衬线体系，字距与字重与线上保持一致。'),
    # 第二行：墨青排版（纸面细线）· 列顺序同上
    dict(idx='05', name='青简', pinyin='qingjian', layout='ink', palette='ink',
         meaning='青竹为简',
         desc='「青简」取青竹为简。墨青版的无卡片版式、直角细线与下划线输入，配上墨青纸白与松石绿；标题改用暖柿黑体并收紧字距，像一份现代排印的简册。'),
    dict(idx='06', name='朱笺', pinyin='zhujian', layout='ink', palette='persimmon',
         meaning='朱红信笺',
         desc='「朱笺」取朱红信笺。墨青版的无卡片与直角细线，配上暖柿的暖纸、墨色与柿红；标题用暖柿黑体，主按钮平涂墨黑，保持刊物感。'),
    dict(idx='07', name='苔痕', pinyin='taihen', layout='ink', palette='sage',
         meaning='阶上苔痕',
         desc='「苔痕」取阶上苔痕。墨青版的无卡片版式与纸面点阵，配上苔原的亚麻、苔绿与陶土；标题用暖柿黑体，保留细线与留白。'),
    dict(idx='08', name='夜读', pinyin='yedu', layout='ink', palette='night',
         meaning='灯下夜读',
         desc='「夜读」取灯下夜读。墨青版的无卡片与细线落到夜航的深空底上，紫与青小面积提亮；标题换成暖柿黑体，像夜里摊开的一本深色刊物。'),
]

def night_root(p):
    lines = [
        f"--page: {p['page']};", f"--bg: {p['bg']};",
        f"--ink: {p['ink']};", f"--ink-2: {p['ink2']};", f"--muted: {p['muted']};", f"--faint: {p['faint']};",
        f"--line: {p['line']};", f"--line-soft: {p['line_soft']};", f"--line-strong: {p['line_strong']};",
        f"--a1: {p['a1']};", f"--a2: {p['a2']};", f"--a3: {p['a3']};",
        f"--ui-text: {p['ui_text']};", f"--on-accent: {p['on_accent']};", f"--ok: {p['ok']};",
        f"--glass-top: {p['glass_top']};", f"--glass-bottom: {p['glass_bottom']};",
        f"--glass-1: {p['glass_1']};", f"--glass-2: {p['glass_2']};", f"--inset-hi: rgba(255, 255, 255, {p['inset_hi']});",
        f"--input-bg: {p['input_bg']};", f"--input-border: {p['input_border']};", f"--placeholder: {p['placeholder']};",
        f"--focus-border: {p['focus_border']};", f"--focus-ring: {p['focus_ring']};",
        f"--btn-1: {p['btn'][0]};", f"--btn-2: {p['btn'][1]};", f"--btn-3: {p['btn'][2]};", f"--btn-glow: {p['btn_glow']};",
        f"--num-1: {p['num'][0]};", f"--num-2: {p['num'][1]};",
        f"--grad-1: {p['grad'][0]};", f"--grad-2: {p['grad'][1]};", f"--grad-3: {p['grad'][2]};",
        f"--aurora-1: {p['aurora'][0]};", f"--aurora-2: {p['aurora'][1]};", f"--aurora-3: {p['aurora'][2]};", f"--aurora-4: {p['aurora'][3]};",
        f"--aurora-op: {p['aurora_op']};", f"--aurora-span-1: {p['span1']};", f"--aurora-span-2: {p['span2']};",
        f"--star-rgb: {p['star_rgb']};", f"--star-alpha: {p['star_alpha']};", f"--star-op: {p['star_op']};",
        f"--login-tint: {p['login_tint']};", f"--home-tint: {p['home_tint']};", f"--nav-bg: {p['nav_bg']};",
        f"--frame-shadow: {p['frame_shadow']};", f"--card-shadow: {p['card_shadow']};", f"--tile-glow: {p['tile_glow']};",
        f"--hero-blob-op: {p['hero_blob_op']};",
        f"--pill-bg: {p['pill_bg']};", f"--pill-border: {p['pill_border']};", f"--pill-text: {p['pill_text']};", f"--pill-dot: {p['pill_dot']};",
    ]
    return '\n'.join('    ' + l for l in lines)

def ink_root(p):
    lines = [
        f"--page: {p['page']};", f"--bg: {p['bg']};",
        f"--ink: {p['ink']};", f"--ink-2: {p['ink2']};", f"--muted: {p['muted']};",
        f"--line: {p['line']};", f"--line-strong: {p['line_strong']};",
        f"--accent: {p['accent']};", f"--accent-text: {p['accent_text']};",
        f"--accent-soft: {p['accent_soft']};", f"--tag-border: {p['tag_border']};", f"--on-accent: {p['on_accent']};",
        f"--btn-bg: {p['btn_bg']};", f"--btn-fg: {p['btn_fg']};", f"--btn-hover-bg: {p['btn_hover']};", f"--btn-hover-fg: {p['btn_hover_fg']};",
        f"--placeholder: {p['placeholder_ink']};", f"--chip-bg: {p['chip_bg']};",
        f"--dots-color: {p['dots_color']};", f"--dots-op: {p['dots_op']};", f"--nav-bg: {p['nav_bg']};",
        f"--frame-shadow: {p['frame_shadow']};", f"--login-tint: {p['login_tint']};",
    ]
    return '\n'.join('    ' + l for l in lines)

manifest = []
for c in COMBOS:
    L, p = LAYOUTS[c['layout']], P[c['palette']]
    tpl = (TPL_DIR / L['tpl']).read_text(encoding='utf-8')
    fname = f"{c['idx']}-{c['pinyin']}.html"
    h1 = f"{c['name']} · {L['cn']}排版 × {p['name']}配色"
    chips = [f"<li>{hexv.upper()} {nm}</li>" for hexv, nm in p['swatches']]
    chips += ['<li>暖柿字体 · 无衬线 + 等宽</li>', f"<li>{L['geom']}</li>"]
    out = (tpl.replace('__ROOT__', night_root(p) if c['layout'] == 'night' else ink_root(p))
              .replace('__TITLE__', h1).replace('__NO__', c['idx'])
              .replace('__H1__', h1).replace('__DESC__', c['desc'])
              .replace('__CHIPS__', '\n'.join('      ' + x for x in chips)))
    (ROOT_DIR / fname).write_text(out, encoding='utf-8')
    manifest.append(dict(
        idx=c['idx'], name=c['name'], pinyin=c['pinyin'], meaning=c['meaning'], desc=c['desc'],
        row=1 if c['layout'] == 'night' else 2,
        col={'ink': 1, 'persimmon': 2, 'sage': 3, 'night': 4}[c['palette']],
        layout=c['layout'], layoutCn=L['cn'], layoutEn=L['en'], geom=L['geom'],
        palette=c['palette'], paletteCn=p['name'], paletteEn=p['en'], dark=p['dark'],
        bg=p['bg'], page=p['page'], ink=p['ink'], accent=p['accent'], accentText=p['accent_text'],
        lum=round(lum(p['bg']), 4), swatches=[dict(hex=h, name=n) for h, n in p['swatches']],
        file=fname,
        login=f"hi-res/{c['idx']}-{c['pinyin']}-login.png",
        home=f"hi-res/{c['idx']}-{c['pinyin']}-home.png",
        poster=f"hi-res/{c['idx']}-{c['pinyin']}-poster.png",
    ))
    print('wrote', fname)

(ROOT_DIR / 'manifest.json').write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding='utf-8')
print('manifest ok:', [f"{m['idx']} {m['name']} L{m['lum']*100:.0f}" for m in manifest])
