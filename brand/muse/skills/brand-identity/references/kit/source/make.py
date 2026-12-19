import sys, io, os
from PIL import Image
from brand import *
from aurora import aurora

OUT = sys.argv[1] if len(sys.argv) > 1 else 'out'
os.makedirs(OUT, exist_ok=True)


def svg_open(w, h):
    return f'<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="0 0 {w} {h}">'


# ---------------------------------------------------------------- avatar 400x400
def avatar():
    bg = aurora(400, 400, seed=5, layout='square', strength=0.55, slope=0.1)
    s = svg_open(400, 400)
    s += f'<image href="{img_href(bg)}" x="0" y="0" width="400" height="400"/>'
    s += mark_group('night', 80, 84, 240)
    s += '</svg>'
    save_png(s, f'{OUT}/calathus-x-avatar-400.png', 400, 400)


# ---------------------------------------------------------------- banner 1500x500
def banner():
    bg = aurora(1500, 500, seed=3, layout='low', strength=0.8, slope=0.35)
    s = svg_open(1500, 500)
    s += f'<image href="{img_href(bg)}" x="0" y="0" width="1500" height="500"/>'
    d, w = text_path('Calathus', SERIF, 150, 96, 228, -0.025)
    s += f'<path d="{d}" fill="{C["paper"]}"/>'
    s += mono('TOKENIZED STOCK BASKETS · LONG OR INVERSE · ONE TOKEN', 17, 100, 286, C['paper2'])
    d1, _ = text_path('The market,', SERIF, 74, 1404, 186, -0.02, anchor='end')
    d2, _ = text_path('by the basket', SERIF_I, 74, 1404, 262, -0.02, anchor='end')
    s += f'<path d="{d1}" fill="{C["paper"]}"/><path d="{d2}" fill="{C["lime"]}"/>'
    s += mono('PRICED FROM HYPERLIQUID · NOT AUDITED', 15, 1404, 438, C['paper2'], anchor='end')
    s += '</svg>'
    save_png(s, f'{OUT}/calathus-x-banner-1500x500.png', 1500, 500)


# ---------------------------------------------------------------- X card 1600x900 (ledger)
def card():
    bg = aurora(1600, 900, seed=11, layout='low', strength=0.42, slope=0.3)
    s = svg_open(1600, 900)
    s += f'<image href="{img_href(bg)}" x="0" y="0" width="1600" height="900"/>'
    s += mono('CALATHUS · LEDGER · SIMULATION', 18, 80, 96, C['paper2'])
    s += mono('NOT LIVE · NOT AUDITED', 18, 1520, 96, C['paper2'], anchor='end')
    s += f'<rect x="80" y="118" width="1440" height="1" fill="{C["paper"]}" fill-opacity="0.18"/>'
    d1, _ = text_path('Hedged NVIDIA,', SERIF, 112, 76, 290, -0.025)
    d2, _ = text_path('26 days in', SERIF_I, 112, 76, 400, -0.025)
    s += f'<path d="{d1}" fill="{C["paper"]}"/><path d="{d2}" fill="{C["paper"]}" fill-opacity="0.72"/>'
    s += inter('A Rebalancer basket: half NVIDIA, half its inverse token.', 26, 80, 470, C['paper2'])

    # ledger, right column
    x0, x1, y = 960, 1520, 196
    s += mono('HOLDING', 16, x0, y, C['muted']) + mono('WEIGHT', 16, x1, y, C['muted'], anchor='end')
    rows = [('NVDA', '52.4%'), ('iNVDA', '47.6%')]
    y += 22
    for t, wgt in rows:
        s += f'<rect x="{x0}" y="{y}" width="{x1 - x0}" height="1" fill="{C["paper"]}" fill-opacity="0.16"/>'
        y += 50
        s += mono(t, 26, x0, y, C['paper'], spacing=0.02) + mono(wgt, 26, x1, y, C['paper'], anchor='end', spacing=0.02)
        y += 22
    s += f'<rect x="{x0}" y="{y}" width="{x1 - x0}" height="1" fill="{C["paper"]}" fill-opacity="0.16"/>'

    y += 74
    s += mono('VALUE PER SHARE', 16, x0, y, C['muted'])
    y += 92
    d, _ = text_path('$1.0081', SERIF, 104, x0 - 4, y, -0.02)
    s += f'<path d="{d}" fill="{C["lime"]}"/>'
    s += mono('FROM $1.0000', 15, x1, y - 6, C['paper2'], anchor='end')
    y += 60
    stats = [('NVIDIA PERP', '123.77 → 117.99 (−4.7%)'), ('REBALANCES', '3'), ('PERFORMANCE FEE', '$2.13')]
    for k, v in stats:
        s += f'<rect x="{x0}" y="{y - 30}" width="{x1 - x0}" height="1" fill="{C["paper"]}" fill-opacity="0.12"/>'
        s += mono(k, 16, x0, y, C['muted']) + mono(v, 18, x1, y, C['paper'], anchor='end', spacing=0.02)
        y += 44

    # footer
    d, _ = text_path('Calathus', SERIF, 40, 80, 836, -0.025)
    s += f'<path d="{d}" fill="{C["paper"]}"/>'
    s += mono('26-DAY SIMULATION · 1-MINUTE STEPS · CALATHUS-SIM', 15, 1520, 830, C['muted'], anchor='end')
    s += '</svg>'
    save_png(s, f'{OUT}/calathus-x-card-ledger-1600x900.png', 1600, 900)


# ---------------------------------------------------------------- aurora backgrounds
def backgrounds():
    aurora(1600, 900, seed=3, layout='wide', strength=1.0, slope=0.25).save(f'{OUT}/calathus-aurora-1600x900.png')


# ---------------------------------------------------------------- vectors
def vectors():
    for sch in ['night', 'forest', 'paper', 'black']:
        open(f'{OUT}/calathus-mark-{sch}.svg', 'w').write(mark_svg(sch, 400))
        save_png(mark_svg(sch, 400), f'{OUT}/calathus-mark-{sch}-400.png')
        for sz in (16, 32):
            save_png(mark_svg_px(sch, sz), f'{OUT}/calathus-mark-{sch}-{sz}.png')
    open(f'{OUT}/calathus-mark-transparent-on-dark.svg', 'w').write(mark_svg('night', 400, bg=False))
    open(f'{OUT}/calathus-mark-transparent-on-light.svg', 'w').write(mark_svg('paper', 400, bg=False))
    open(f'{OUT}/calathus-favicon-16.svg', 'w').write(mark_svg_px('night', 16))
    open(f'{OUT}/calathus-favicon-32.svg', 'w').write(mark_svg_px('night', 32))
    open(f'{OUT}/calathus-wordmark-paper.svg', 'w').write(wordmark_svg(C['paper']))
    open(f'{OUT}/calathus-wordmark-ink.svg', 'w').write(wordmark_svg(C['ink']))
    open(f'{OUT}/calathus-lockup-night.svg', 'w').write(lockup_svg('night'))
    open(f'{OUT}/calathus-lockup-paper.svg', 'w').write(lockup_svg('paper'))
    save_png(lockup_svg('night'), f'{OUT}/calathus-lockup-night.png')
    save_png(lockup_svg('paper'), f'{OUT}/calathus-lockup-paper.png')
    save_png(wordmark_svg(C['paper'], bg=C['night']), f'{OUT}/calathus-wordmark-night.png')
    save_png(wordmark_svg(C['ink'], bg=C['paper']), f'{OUT}/calathus-wordmark-paper.png')


if __name__ == '__main__':
    which = sys.argv[2:] or ['avatar', 'banner', 'card', 'backgrounds', 'vectors']
    for w in which:
        globals()[w]()
