"""Render Calathus's stock cards (web/src/components/Cert.tsx, StockCert, size lg) and basket cards
(Card / BasketCert, size lg) to PNG, following the app's CSS. Used for the brand book's reference
images and as face textures for the 3D card model. Prices are placeholders: label them as such.
"""
import io, math, os, re, sys
import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageOps, ImageEnhance, ImageChops
import cairosvg
sys.path.insert(0, os.path.dirname(__file__))
from brand import text_path, mark_bands, C

REPO = '/home/claude/necokizz/calathus/web/src'
LOGOS = os.path.join(REPO, 'assets/logos')


def card_colors():
    s = open(os.path.join(REPO, 'cardColors.ts')).read()
    return {m[0]: (m[1], m[2]) for m in re.findall(r'"?([A-Z0-9.]+)"?:\s*\{\s*c:\s*"(#[0-9A-Fa-f]{6})",\s*l:\s*"(#[0-9A-Fa-f]{6})"', s)}


CC = card_colors()
NAMES = {'NVDA': 'NVIDIA', 'MSFT': 'Microsoft', 'TSLA': 'Tesla', 'GOOGL': 'Alphabet Class A',
         'SPY': 'SPDR S&P 500 ETF', 'AAPL': 'Apple', 'AMZN': 'Amazon', 'META': 'Meta Platforms'}
SC = {'lg': dict(w=218, h=312, r=22, pad=15, badge=30, wm=(170, -38, 118)),
      'md': dict(w=150, h=215, r=16, pad=10, badge=22, wm=(118, -28, 80))}


def tickerPx(n, size):
    if size == 'lg':
        return 50 if n >= 5 else 60 if n == 4 else 72
    return 34 if n >= 5 else 41 if n == 4 else 50


def rgb(h):
    h = h.lstrip('#')
    return np.array([int(h[i:i + 2], 16) for i in (0, 2, 4)], np.float32)


def radial_layer(W, H, rx, ry, cx, cy, color):
    """CSS radial-gradient(rx% ry% at cx% cy%, color 0%, transparent 100%) -> premultiplied rgba."""
    y, x = np.mgrid[0:H, 0:W].astype(np.float32)
    d = np.sqrt(((x - cx * W) / (rx * W)) ** 2 + ((y - cy * H) / (ry * H)) ** 2)
    a = np.clip(1 - d, 0, 1)
    return a


def glow_image(w, h, c, l, S, ground='#000000'):
    """The .scard-glow layer: inset -30px, the five gradients, blur(18px), clipped to the card."""
    W, H = int((w + 60) * S), int((h + 60) * S)
    c, l = rgb(c), rgb(l)
    yy = np.linspace(0, 1, H, dtype=np.float32)[:, None]
    # bottom layer: linear-gradient(180deg, #000 0, #000 20%, c 48%, c 60%, l 82%, l 100%)
    g0 = rgb(ground)
    stops = [(0, g0), (0.2, g0), (0.48, c), (0.6, c), (0.82, l), (1.0, l)]
    base = np.zeros((H, 1, 3), np.float32)
    for (p0, c0), (p1, c1) in zip(stops, stops[1:]):
        m = (yy >= p0) & (yy <= p1)
        t = np.where(m, (yy - p0) / max(p1 - p0, 1e-6), 0)
        base = np.where(m[..., None], c0 * (1 - t[..., None]) + c1 * t[..., None], base)
    img = np.broadcast_to(base, (H, W, 3)).copy()
    layers = [(0.38, 0.22, 0.28, 0.52, c), (0.30, 0.34, 0.66, 0.40, c),
              (0.34, 0.16, 0.64, 0.74, l), (0.28, 0.14, 0.30, 0.80, l)]
    for rx, ry, cx, cy, col in reversed(layers):  # first listed is on top
        a = radial_layer(W, H, rx, ry, cx, cy, col)[..., None]
        img = col * a + img * (1 - a)
    im = Image.fromarray(np.clip(img, 0, 255).astype(np.uint8))
    im = im.filter(ImageFilter.GaussianBlur(18 * S / 2))  # CSS blur(18px) is a std dev of 18px; PIL radius ~ std dev
    im = im.filter(ImageFilter.GaussianBlur(18 * S / 2))
    return im.crop((int(30 * S), int(30 * S), int(30 * S + w * S), int(30 * S + h * S)))


def watermark(t, size, S):
    src = os.path.join(LOGOS, f'{t}.png')
    if not os.path.exists(src):
        return None
    im = Image.open(src).convert('RGB').resize((int(size * S), int(size * S)), Image.LANCZOS)
    im = ImageOps.invert(ImageOps.grayscale(im).convert('RGB'))
    im = ImageEnhance.Contrast(im).enhance(1.6)
    mask = Image.new('L', im.size, 0)
    r = 0.41 * im.size[0]
    cx = im.size[0] / 2
    ImageDraw.Draw(mask).ellipse((cx - r, cx - r, cx + r, cx + r), fill=255)
    im.putalpha(mask)
    return im.rotate(14, resample=Image.BICUBIC, expand=True)  # CSS rotate(-14deg) is clockwise-negative


def mark_svg_group(x, y, size, rim, body):
    p = mark_bands()
    s = size / 100
    return (f'<g transform="translate({x},{y}) scale({s})"><path d="{p[0]}" fill="{rim}"/>'
            f'<path d="{p[1]}" fill="{body}"/><path d="{p[2]}" fill="{body}"/></g>')


def logo_data(t):
    import base64
    src = os.path.join(LOGOS, f'{t}.png')
    return 'data:image/png;base64,' + base64.b64encode(open(src, 'rb').read()).decode() if os.path.exists(src) else None


def archivo_metrics():
    from fontTools.ttLib import TTFont
    f = TTFont(os.path.expanduser('~/.fonts/ArchivoBlack-Regular.ttf'))
    return f['hhea'].ascent / 1000, -f['hhea'].descent / 1000


ASC, DESC = archivo_metrics()


def stock_card(t, size='lg', price='$123.45', change=1.23, S=4, rounded=True):
    d = SC[size]
    w, h, r, pad = d['w'], d['h'], d['r'], d['pad']
    c, l = CC.get(t, ('#4FAE12', '#EBF7E2'))
    W, H = int(w * S), int(h * S)
    card = Image.new('RGB', (W, H), (0, 0, 0))
    card.paste(glow_image(w, h, c, l, S), (0, 0))
    # print grain, overlay at 22%
    rng = np.random.default_rng(1)
    a = np.asarray(card).astype(np.float32)
    a += rng.normal(0, 7, a.shape[:2])[..., None] * 0.22 * 2
    card = Image.fromarray(np.clip(a, 0, 255).astype(np.uint8))
    # watermark: screen blend at 20%
    wm = watermark(t, d['wm'][0], S)
    if wm is not None:
        layer = Image.new('RGB', (W, H), (0, 0, 0))
        m = Image.new('L', (W, H), 0)
        sz = d['wm'][0] * S
        x = int(W - (d['wm'][1] * S) - sz - (wm.size[0] - sz) / 2)
        y = int(d['wm'][2] * S - (wm.size[1] - sz) / 2)
        layer.paste(wm.convert('RGB'), (x, y), wm.split()[3])
        m.paste(wm.split()[3], (x, y))
        scr = ImageChops.screen(card, layer)
        card = Image.composite(Image.blend(card, scr, 0.2), card, m)

    # vector overlay
    px = tickerPx(len(t), size)
    o = [f'<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="{W}" height="{H}" viewBox="0 0 {w} {h}">']
    fr = max(4, r - 7)
    ins = 8 if size == 'lg' else 6
    o.append(f'<rect x="{ins + .5}" y="{ins + .5}" width="{w - 2 * ins - 1}" height="{h - 2 * ins - 1}" rx="{fr}" fill="none" stroke="#fff" stroke-opacity="0.26" stroke-width="1"/>')
    o.append(f'<rect x=".5" y=".5" width="{w - 1}" height="{h - 1}" rx="{r}" fill="none" stroke="#fff" stroke-opacity="0.16" stroke-width="1"/>')
    # top row: the Calathus mark (lime rim) and the logo badge
    ms = 18 if size == 'lg' else 14
    bd = d['badge']
    o.append(mark_svg_group(pad, pad + (bd - ms) / 2, ms, C['lime'], '#ffffff'))
    lg = logo_data(t)
    bx, by = w - pad - bd, pad
    o.append(f'<clipPath id="b"><circle cx="{bx + bd / 2}" cy="{by + bd / 2}" r="{bd / 2}"/></clipPath>')
    o.append(f'<circle cx="{bx + bd / 2}" cy="{by + bd / 2}" r="{bd / 2 + 2}" fill="#fff" fill-opacity="0.25"/>')
    o.append(f'<circle cx="{bx + bd / 2}" cy="{by + bd / 2}" r="{bd / 2}" fill="#fff"/>')
    if lg:
        o.append(f'<image xlink:href="{lg}" x="{bx}" y="{by}" width="{bd}" height="{bd}" clip-path="url(#b)" preserveAspectRatio="xMidYMid slice"/>')
    # ticker, solid then outline
    lh = px * 0.86
    top = pad + bd + (24 if size == 'lg' else 16)
    base1 = top + (lh - (ASC + DESC) * px) / 2 + ASC * px
    d1, _ = text_path(t, '../../root/.fonts/ArchivoBlack-Regular.ttf' if False else 'ArchivoBlack-Regular.ttf', px, pad, base1, -0.04)
    o.append(f'<path d="{d1}" fill="#fff"/>')
    d2, _ = text_path(t, 'ArchivoBlack-Regular.ttf', px, pad, base1 + lh, -0.04)
    o.append(f'<path d="{d2}" fill="none" stroke="#fff" stroke-opacity="0.9" stroke-width="1.2"/>')
    if size == 'lg':
        ny = top + 2 * lh + 10 + 11 * 0.95
        o.append(f'<text x="{pad}" y="{ny}" font-family="Inter" font-weight="500" font-size="11" fill="#fff" fill-opacity="0.92">{NAMES.get(t, t).replace('&', '&amp;')}</text>')
    # price bar
    cr = rgb(c) * 0.538
    bh = 51.7 if size == 'lg' else 40
    by2 = h - pad - bh
    br = 12 if size == 'lg' else 9
    o.append(f'<rect x="{pad + .5}" y="{by2 + .5}" width="{w - 2 * pad - 1}" height="{bh - 1}" rx="{br}" fill="rgb({cr[0]:.0f},{cr[1]:.0f},{cr[2]:.0f})" fill-opacity="0.78" stroke="#fff" stroke-opacity="0.24"/>')
    o.append(f'<line x1="{pad + br}" y1="{by2 + 1.5}" x2="{w - pad - br}" y2="{by2 + 1.5}" stroke="#fff" stroke-opacity="0.28"/>')
    pfs, cfs = (14, 10) if size == 'lg' else (11, 9)
    px0 = pad + (13 if size == 'lg' else 10)
    up = change >= 0
    o.append(f'<text x="{px0}" y="{by2 + bh / 2 - 1}" font-family="JetBrains Mono" font-weight="600" font-size="{pfs}" letter-spacing="{-0.02 * pfs}" fill="#fff">{price}</text>')
    o.append(f'<text x="{px0}" y="{by2 + bh / 2 + cfs + 2}" font-family="JetBrains Mono" font-weight="600" font-size="{cfs}" fill="{"#c6f5a0" if up else "#ffb3be"}">{"▲" if up else "▼"} {abs(change):.2f}%</text>')
    if size == 'lg':
        cx, cy = w - pad - 10 - 14, by2 + bh / 2
        o.append(f'<circle cx="{cx}" cy="{cy}" r="14" fill="#fff"/>')
        o.append(f'<path d="M{cx} {cy - 5}v10M{cx - 5} {cy}h10" stroke="#111" stroke-width="1.8" stroke-linecap="round"/>')
    o.append('</svg>')
    ov = Image.open(io.BytesIO(cairosvg.svg2png(bytestring=''.join(o).encode(), output_width=W, output_height=H))).convert('RGBA')
    card = card.convert('RGBA')
    card.alpha_composite(ov)
    if rounded:
        m = Image.new('L', (W, H), 0)
        ImageDraw.Draw(m).rounded_rectangle((0, 0, W - 1, H - 1), radius=r * S, fill=255)
        card.putalpha(m)
    return card


# ------------------------------------------------------------------ basket card (Card / BasketCert)
THEMES = [(('#C5DAC5', '#5E8C78', '#293234'), '#0B0C0E'), (('#C9A6E0', '#6E5A9E', '#241F33'), '#F6F8F5'),
          (('#E3B98F', '#A0643F', '#3A2418'), '#0B0C0E'), (('#8FB3D9', '#3F6390', '#17243A'), '#F6F8F5'),
          (('#9FD3C7', '#3E8A7B', '#142A26'), '#0B0C0E')]
DIM = {'lg': dict(w=236, h=308, r=26, pad=20, name=19, num=38, logo=34, badge=30),
       'md': dict(w=176, h=230, r=22, pad=16, name=15, num=28, logo=26, badge=24)}


def basket_card(name, logos, big='+0.00%', sub='$1.00 · 30d', theme=0, size='lg', S=4):
    d = DIM[size]
    w, h = d['w'], d['h']
    stops, ink = THEMES[theme % 5]
    W, H = int(w * S), int(h * S)
    # linear-gradient(152deg, s0 0%, s1 55%, s2 100%)
    ang = math.radians(152)
    dx, dy = math.sin(ang), -math.cos(ang)
    L = abs(w * dx) + abs(h * dy)
    y, x = np.mgrid[0:H, 0:W].astype(np.float32) / S
    t = ((x - w / 2) * dx + (y - h / 2) * dy) / L + 0.5
    s0, s1, s2 = (rgb(s) for s in stops)
    t3 = t[..., None]
    img = np.where(t3 < 0.55, s0 + (s1 - s0) * np.clip(t3 / 0.55, 0, 1), s1 + (s2 - s1) * np.clip((t3 - 0.55) / 0.45, 0, 1))
    card = Image.fromarray(np.clip(img, 0, 255).astype(np.uint8)).convert('RGBA')
    pad = d['pad']
    o = [f'<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="{W}" height="{H}" viewBox="0 0 {w} {h}">']
    o.append(f'<rect x=".5" y=".5" width="{w - 1}" height="{h - 1}" rx="{d["r"]}" fill="none" stroke="#fff" stroke-opacity="0.18"/>')
    bp, br = d['badge'], pad - 3
    o.append(f'<rect x="{w - br - bp}" y="{br}" width="{bp}" height="{bp}" rx="{bp * 0.32}" fill="#0b0c0e" fill-opacity="0.82"/>')
    ms = bp * 0.62
    o.append(mark_svg_group(w - br - bp + (bp - ms) / 2, br + (bp - ms) / 2, ms, C['lime'], '#C5DAC5'))
    o.append(f'<text x="{pad}" y="{pad + d["name"] * 0.95}" font-family="Inter" font-weight="700" font-size="{d["name"]}" fill="{ink}">{name}</text>')
    # bottom block: logos, big number (serif 500), sub (mono)
    sub_fs = max(10, d['name'] * 0.72)
    y_sub = h - pad - 2
    y_big = y_sub - sub_fs * 1.2 - 2
    lpx = d['logo']
    y_logo = y_big - d['num'] * 1.0 - pad * 0.45 - (lpx + 4)
    for i, tk in reversed(list(enumerate(logos[:4]))):  # the first logo sits on top
        cx = pad + i * (lpx + 4 - lpx / 3) + (lpx + 4) / 2
        cy = y_logo + (lpx + 4) / 2
        o.append(f'<circle cx="{cx}" cy="{cy}" r="{lpx / 2 + 2}" fill="#000" fill-opacity="0.25"/>')
        o.append(f'<circle cx="{cx}" cy="{cy}" r="{lpx / 2}" fill="#EEF2ED"/>')
        lg = logo_data(tk)
        if lg:
            o.append(f'<clipPath id="l{i}"><circle cx="{cx}" cy="{cy}" r="{lpx / 2}"/></clipPath>')
            o.append(f'<image xlink:href="{lg}" x="{cx - lpx / 2}" y="{cy - lpx / 2}" width="{lpx}" height="{lpx}" clip-path="url(#l{i})"/>')
    # draw logos in reverse z (first on top)
    dn, _ = text_path(big, 'InstrumentSerif-Regular.ttf', d['num'], pad, y_big, -0.02)
    o.append(f'<path d="{dn}" fill="{ink}"/>')
    o.append(f'<text x="{pad}" y="{y_sub}" font-family="JetBrains Mono" font-size="{sub_fs}" fill="{ink}" fill-opacity="0.72">{sub}</text>')
    o.append('</svg>')
    ov = Image.open(io.BytesIO(cairosvg.svg2png(bytestring=''.join(o).encode(), output_width=W, output_height=H))).convert('RGBA')
    card.alpha_composite(ov)
    m = Image.new('L', (W, H), 0)
    ImageDraw.Draw(m).rounded_rectangle((0, 0, W - 1, H - 1), radius=d['r'] * S, fill=255)
    card.putalpha(m)
    return card


# ------------------------------------------------------------------ card back (for 3D and video)
def card_back(size='lg', S=4):
    d = SC[size]
    w, h, r = d['w'], d['h'], d['r']
    W, H = int(w * S), int(h * S)
    o = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {w} {h}">',
         f'<rect width="{w}" height="{h}" rx="{r}" fill="{C["night"]}"/>',
         f'<rect x="8.5" y="8.5" width="{w - 17}" height="{h - 17}" rx="{r - 7}" fill="none" stroke="{C["paper"]}" stroke-opacity="0.22"/>',
         f'<rect x=".5" y=".5" width="{w - 1}" height="{h - 1}" rx="{r}" fill="none" stroke="#fff" stroke-opacity="0.16"/>']
    ms = w * 0.42
    o.append(mark_svg_group((w - ms) / 2, h * 0.36 - ms / 2, ms, C['lime'], C['paper']))
    dw, ww = text_path('Calathus', 'InstrumentSerif-Regular.ttf', 30, w / 2, h * 0.64, -0.025, anchor='middle')
    o.append(f'<path d="{dw}" fill="{C["paper"]}"/>')
    o.append(f'<text x="{w / 2}" y="{h - 24}" text-anchor="middle" font-family="JetBrains Mono" font-size="7.5" letter-spacing="0.9" fill="{C["paper"]}" fill-opacity="0.55">THE MARKET, BY THE BASKET</text>')
    o.append('</svg>')
    im = Image.open(io.BytesIO(cairosvg.svg2png(bytestring=''.join(o).encode(), output_width=W, output_height=H))).convert('RGBA')
    return im


# ------------------------------------------------------------------ inverse token card (iNVDA): the stock card turned over
INK, PAPER, FOREST, LIME, GREY = '#0b0c0e', '#f3efe4', '#123e2b', '#d2e39a', '#b9b4a6'


def inverse_card(t, size='lg', price='$1.0317', change=3.31, S=4, rounded=True):
    """iNVDA: paper ground, the stock's colour glowing DOWN from the top (the stock card flipped),
    ink type, the plain i in forest, a -1x tag. Up is lime, down is grey, on an ink price bar."""
    d = SC[size]
    w, h, r, pad = d['w'], d['h'], d['r'], d['pad']
    c, l = CC.get(t, ('#4FAE12', '#EBF7E2'))
    W, H = int(w * S), int(h * S)
    g = glow_image(w, h, c, l, S, ground=PAPER).transpose(Image.FLIP_TOP_BOTTOM)
    card = g.convert('RGB')
    rng = np.random.default_rng(2)
    a = np.asarray(card).astype(np.float32)
    a += rng.normal(0, 5, a.shape[:2])[..., None] * 0.4
    card = Image.fromarray(np.clip(a, 0, 255).astype(np.uint8))
    # watermark: the logo upside down, low and left, multiplied in faintly
    src = os.path.join(LOGOS, f'{t}.png')
    if os.path.exists(src) and size != 'sm':
        sz = d['wm'][0]
        im = Image.open(src).convert('RGB').resize((int(sz * S), int(sz * S)), Image.LANCZOS)
        im = ImageOps.grayscale(im).convert('RGB')
        m = Image.new('L', im.size, 0)
        rr = 0.41 * im.size[0]; cx = im.size[0] / 2
        ImageDraw.Draw(m).ellipse((cx - rr, cx - rr, cx + rr, cx + rr), fill=255)
        im.putalpha(m)
        im = im.rotate(194, resample=Image.BICUBIC, expand=True)
        x = int(d['wm'][1] * S - (im.size[0] - sz * S) / 2)
        y = int(H - d['wm'][2] * S - sz * S - (im.size[1] - sz * S) / 2)
        layer = Image.new('RGB', (W, H), (255, 255, 255)); mm = Image.new('L', (W, H), 0)
        layer.paste(im.convert('RGB'), (x, y), im.split()[3]); mm.paste(im.split()[3], (x, y))
        card = Image.composite(Image.blend(card, ImageChops.multiply(card, layer), 0.14), card, mm)
    px = tickerPx(len('i' + t), size)
    o = [f'<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="{W}" height="{H}" viewBox="0 0 {w} {h}">']
    fr = max(4, r - 7); ins = 8 if size == 'lg' else 6
    o.append(f'<rect x="{ins + .5}" y="{ins + .5}" width="{w - 2 * ins - 1}" height="{h - 2 * ins - 1}" rx="{fr}" fill="none" stroke="{INK}" stroke-opacity="0.22"/>')
    o.append(f'<rect x=".5" y=".5" width="{w - 1}" height="{h - 1}" rx="{r}" fill="none" stroke="{INK}" stroke-opacity="0.14"/>')
    ms = 18 if size == 'lg' else 14
    bd = d['badge']
    o.append(mark_svg_group(pad, pad + (bd - ms) / 2, ms, FOREST, INK))
    tag_fs = 9.5 if size == 'lg' else 8
    tx = pad + ms + 6
    o.append(f'<rect x="{tx}" y="{pad + bd / 2 - tag_fs * 0.85}" width="{tag_fs * 2.9}" height="{tag_fs * 1.7}" rx="2" fill="{INK}"/>')
    o.append(f'<text x="{tx + tag_fs * 1.45}" y="{pad + bd / 2 + tag_fs * 0.36}" text-anchor="middle" font-family="JetBrains Mono" font-weight="600" font-size="{tag_fs}" fill="{PAPER}">−1×</text>')
    lg = logo_data(t)
    bx, by = w - pad - bd, pad
    o.append(f'<clipPath id="b"><circle cx="{bx + bd / 2}" cy="{by + bd / 2}" r="{bd / 2}"/></clipPath>')
    o.append(f'<circle cx="{bx + bd / 2}" cy="{by + bd / 2}" r="{bd / 2 + 2}" fill="{FOREST}"/>')
    o.append(f'<circle cx="{bx + bd / 2}" cy="{by + bd / 2}" r="{bd / 2}" fill="#fff"/>')
    if lg:
        o.append(f'<image xlink:href="{lg}" x="{bx}" y="{by}" width="{bd}" height="{bd}" clip-path="url(#b)" preserveAspectRatio="xMidYMid slice"/>')
    lh = px * 0.86
    top = pad + bd + (24 if size == 'lg' else 16)
    base1 = top + (lh - (ASC + DESC) * px) / 2 + ASC * px
    di, wi = text_path('i', 'ArchivoBlack-Regular.ttf', px, pad, base1, -0.04)
    dt, _ = text_path(t, 'ArchivoBlack-Regular.ttf', px, pad + wi - 0.04 * px, base1, -0.04)
    o.append(f'<path d="{di}" fill="{INK}"/><path d="{dt}" fill="{INK}"/>')
    d2, _ = text_path('i' + t, 'ArchivoBlack-Regular.ttf', px, pad, base1 + lh, -0.04)
    o.append(f'<path d="{d2}" fill="none" stroke="{INK}" stroke-opacity="0.85" stroke-width="1.2"/>')
    if size == 'lg':
        ny = top + 2 * lh + 10 + 11 * 0.95
        o.append(f'<text x="{pad}" y="{ny}" font-family="Inter" font-weight="500" font-size="11" fill="{INK}" fill-opacity="0.8">Inverse {NAMES.get(t, t).replace("&", "&amp;")}</text>')
    cr = rgb(c) * 0.16 + rgb(INK) * 0.84
    bh = 51.7 if size == 'lg' else 40
    by2 = h - pad - bh
    br = 12 if size == 'lg' else 9
    o.append(f'<rect x="{pad + .5}" y="{by2 + .5}" width="{w - 2 * pad - 1}" height="{bh - 1}" rx="{br}" fill="rgb({cr[0]:.0f},{cr[1]:.0f},{cr[2]:.0f})" fill-opacity="0.92" stroke="{PAPER}" stroke-opacity="0.2"/>')
    pfs, cfs = (14, 10) if size == 'lg' else (11, 9)
    px0 = pad + (13 if size == 'lg' else 10)
    up = change >= 0
    o.append(f'<text x="{px0}" y="{by2 + bh / 2 - 1}" font-family="JetBrains Mono" font-weight="600" font-size="{pfs}" letter-spacing="{-0.02 * pfs}" fill="{PAPER}">{price}</text>')
    o.append(f'<text x="{px0}" y="{by2 + bh / 2 + cfs + 2}" font-family="JetBrains Mono" font-weight="600" font-size="{cfs}" fill="{LIME if up else GREY}">{"▲" if up else "▼"} {abs(change):.2f}%</text>')
    if size == 'lg':
        cx, cy = w - pad - 10 - 14, by2 + bh / 2
        o.append(f'<circle cx="{cx}" cy="{cy}" r="14" fill="{PAPER}"/>')
        o.append(f'<path d="M{cx} {cy - 5}v10M{cx - 5} {cy}h10" stroke="{INK}" stroke-width="1.8" stroke-linecap="round"/>')
    o.append('</svg>')
    ov = Image.open(io.BytesIO(cairosvg.svg2png(bytestring=''.join(o).encode(), output_width=W, output_height=H))).convert('RGBA')
    card = card.convert('RGBA'); card.alpha_composite(ov)
    if rounded:
        mk = Image.new('L', (W, H), 0)
        ImageDraw.Draw(mk).rounded_rectangle((0, 0, W - 1, H - 1), radius=r * S, fill=255)
        card.putalpha(mk)
    return card


def card_back_paper(size='lg', S=4):
    """The inverse card's back: paper, forest mark, ink wordmark."""
    d = SC[size]
    w, h, r = d['w'], d['h'], d['r']
    W, H = int(w * S), int(h * S)
    o = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {w} {h}">',
         f'<rect width="{w}" height="{h}" rx="{r}" fill="{PAPER}"/>',
         f'<rect x="8.5" y="8.5" width="{w - 17}" height="{h - 17}" rx="{r - 7}" fill="none" stroke="{INK}" stroke-opacity="0.2"/>']
    ms = w * 0.42
    o.append(mark_svg_group((w - ms) / 2, h * 0.36 - ms / 2, ms, FOREST, FOREST))
    dw, _ = text_path('Calathus', 'InstrumentSerif-Regular.ttf', 30, w / 2, h * 0.64, -0.025, anchor='middle')
    o.append(f'<path d="{dw}" fill="{INK}"/>')
    o.append(f'<text x="{w / 2}" y="{h - 24}" text-anchor="middle" font-family="JetBrains Mono" font-size="7.5" letter-spacing="0.9" fill="{INK}" fill-opacity="0.55">HOLD THE MARKET, EITHER WAY</text>')
    o.append('</svg>')
    return Image.open(io.BytesIO(cairosvg.svg2png(bytestring=''.join(o).encode(), output_width=W, output_height=H))).convert('RGBA')
