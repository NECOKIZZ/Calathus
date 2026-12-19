"""Calathus brand kit builder: mark, wordmark, avatar, banner, X card.
Everything is drawn as SVG (text outlined from the font files), then rasterised with cairosvg.
"""
import base64, io, math, os
from fontTools.ttLib import TTFont
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
import cairosvg
from PIL import Image

FONTS = os.path.expanduser('~/.fonts')
C = dict(night='#07120c', forest='#123e2b', lime='#d2e39a', paper='#f3efe4',
         ink='#0b0c0e', black='#000000', paper2='#b9b4a6', muted='#7f8a80', line='#2a3a30')

# ---------------------------------------------------------------- text to paths
_fonts = {}

def font(name):
    if name not in _fonts:
        _fonts[name] = TTFont(os.path.join(FONTS, name))
    return _fonts[name]

SERIF = 'InstrumentSerif-Regular.ttf'
SERIF_I = 'InstrumentSerif-Italic.ttf'


def text_path(text, fname, size, x, y, tracking=0.0, anchor='start'):
    """Return (svg path d, width) for text with baseline at y."""
    f = font(fname)
    upm = f['head'].unitsPerEm
    cmap = f.getBestCmap()
    gs = f.getGlyphSet()
    hmtx = f['hmtx']
    kern = _kern_table(f)
    s = size / upm
    names = [cmap[ord(ch)] for ch in text]
    total = 0
    for i, g in enumerate(names):
        total += hmtx[g][0]
        if i < len(names) - 1:
            total += kern.get((g, names[i + 1]), 0) + tracking * upm
    width = total * s
    if anchor == 'middle':
        x -= width / 2
    elif anchor == 'end':
        x -= width
    pen = SVGPathPen(gs)
    cx = 0
    for i, g in enumerate(names):
        tp = TransformPen(pen, (s, 0, 0, -s, x + cx * s, y))
        gs[g].draw(tp)
        cx += hmtx[g][0]
        if i < len(names) - 1:
            cx += kern.get((g, names[i + 1]), 0) + tracking * upm
    return pen.getCommands(), width


def _kern_table(f):
    """Pair kerning from GPOS PairPos format 1 (good enough for Latin)."""
    if hasattr(f, '_kp'):
        return f._kp
    kp = {}
    try:
        gpos = f['GPOS'].table
        for li in gpos.LookupList.Lookup:
            if li.LookupType not in (2, 9):
                continue
            for st in li.SubTable:
                if li.LookupType == 9:
                    st = st.ExtSubTable
                if st.Format == 1:
                    cov = st.Coverage.glyphs
                    for i, first in enumerate(cov):
                        for pvr in st.PairSet[i].PairValueRecord:
                            v = getattr(pvr.Value1, 'XAdvance', 0) if pvr.Value1 else 0
                            if v:
                                kp[(first, pvr.SecondGlyph)] = v
                elif st.Format == 2:
                    cov = st.Coverage.glyphs
                    c1 = st.ClassDef1.classDefs
                    c2 = st.ClassDef2.classDefs
                    seconds = {}
                    for g, c in c2.items():
                        seconds.setdefault(c, []).append(g)
                    for first in cov:
                        r = st.Class1Record[c1.get(first, 0)]
                        for ci, rec in enumerate(r.Class2Record):
                            v = getattr(rec.Value1, 'XAdvance', 0) if rec.Value1 else 0
                            if v and ci in seconds:
                                for sg in seconds[ci]:
                                    kp.setdefault((first, sg), v)
    except Exception:
        pass
    f._kp = kp
    return kp


# ---------------------------------------------------------------- the mark
def mark_bands(cx=50, yt=29, R=42, gap=4.6):
    """Three bands of a bowl: a half disc, flat side up, cut twice.
    Returns three path strings: rim (top), body, base."""
    depth = R
    h = (depth - 2 * gap) / 3
    edges = [(0, h), (h + gap, 2 * h + gap), (2 * h + 2 * gap, depth)]
    paths = []
    for (a, b) in edges:
        y1, y2 = yt + a, yt + b
        w1 = math.sqrt(max(R * R - a * a, 0))
        w2 = math.sqrt(max(R * R - b * b, 0))
        if w2 < 0.01:  # bottom cap closes in a point
            d = (f'M{cx - w1:.3f},{y1:.3f} L{cx + w1:.3f},{y1:.3f} '
                 f'A{R},{R} 0 0 1 {cx - w1:.3f},{y1:.3f} Z')
        else:
            d = (f'M{cx - w1:.3f},{y1:.3f} L{cx + w1:.3f},{y1:.3f} '
                 f'A{R},{R} 0 0 1 {cx + w2:.3f},{y2:.3f} '
                 f'L{cx - w2:.3f},{y2:.3f} A{R},{R} 0 0 1 {cx - w1:.3f},{y1:.3f} Z')
        paths.append(d)
    return paths


SCHEMES = {
    # background, rim, body
    'night': (C['night'], C['lime'], C['paper']),
    'black': (C['black'], C['lime'], C['paper']),
    'forest': (C['forest'], C['lime'], C['paper']),
    'paper': (C['paper'], C['forest'], C['forest']),
    'mono-ink': (C['paper'], C['ink'], C['ink']),
}


def mark_group(scheme, x=0, y=0, size=100, small=False):
    _, rim, body = SCHEMES[scheme]
    gap = 9.0 if small else 4.6
    p = mark_bands(gap=gap)
    s = size / 100
    return (f'<g transform="translate({x},{y}) scale({s})">'
            f'<path d="{p[0]}" fill="{rim}"/><path d="{p[1]}" fill="{body}"/>'
            f'<path d="{p[2]}" fill="{body}"/></g>')


def mark_svg(scheme='night', size=400, bg=True, small=False, pad=0.0):
    bgc = SCHEMES[scheme][0]
    inner = size * (1 - 2 * pad)
    body = mark_group(scheme, size * pad, size * pad, inner, small)
    rect = f'<rect width="{size}" height="{size}" fill="{bgc}"/>' if bg else ''
    return (f'<svg xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}" '
            f'viewBox="0 0 {size} {size}">{rect}{body}</svg>')


# ---------------------------------------------------------------- wordmark
def wordmark_svg(color=C['paper'], size=200, bg=None, pad=40, tracking=-0.025):
    d, w = text_path('Calathus', SERIF, size, pad, pad + size * 0.74, tracking)
    W, H = int(w + 2 * pad), int(size * 0.98 + 2 * pad)
    rect = f'<rect width="{W}" height="{H}" fill="{bg}"/>' if bg else ''
    return (f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}">'
            f'{rect}<path d="{d}" fill="{color}"/></svg>')


def lockup_svg(scheme='night', size=160, bg=True):
    bgc, rim, body = SCHEMES[scheme]
    word = C['paper'] if scheme != 'paper' else C['ink']
    pad = size * 0.4
    m = size * 1.05
    d, w = text_path('Calathus', SERIF, size, pad + m + size * 0.28, pad + size * 0.77, -0.025)
    W, H = int(pad * 2 + m + size * 0.28 + w), int(size + pad * 2)
    rect = f'<rect width="{W}" height="{H}" fill="{bgc}"/>' if bg else ''
    g = mark_group(scheme, pad, pad + size * 0.5 - m * 0.5 + size * 0.02, m)
    return (f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}">'
            f'{rect}{g}<path d="{d}" fill="{word}"/></svg>')


# ---------------------------------------------------------------- rendering
def png_bytes(svg, w=None, h=None):
    return cairosvg.svg2png(bytestring=svg.encode(), output_width=w, output_height=h)


def save_png(svg, path, w=None, h=None):
    with open(path, 'wb') as f:
        f.write(png_bytes(svg, w, h))


def img_href(pil):
    b = io.BytesIO()
    pil.save(b, 'PNG')
    return 'data:image/png;base64,' + base64.b64encode(b.getvalue()).decode()


def mono(text, size, x, y, color, anchor='start', weight=400, spacing=0.08):
    return (f'<text x="{x}" y="{y}" font-family="JetBrains Mono" font-weight="{weight}" '
            f'font-size="{size}" letter-spacing="{size * spacing:.2f}" fill="{color}" '
            f'text-anchor="{anchor}">{text}</text>')


def inter(text, size, x, y, color, anchor='start', weight=400):
    return (f'<text x="{x}" y="{y}" font-family="Inter" font-weight="{weight}" '
            f'font-size="{size}" fill="{color}" text-anchor="{anchor}">{text}</text>')


# ---------------------------------------------------------------- pixel-fitted small marks
def mark_bands_px(cx, yt, R, edges):
    paths = []
    for (a, b) in edges:
        y1, y2 = yt + a, yt + b
        w1 = math.sqrt(max(R * R - a * a, 0))
        w2 = math.sqrt(max(R * R - b * b, 0))
        paths.append(f'M{cx - w1:.3f},{y1} L{cx + w1:.3f},{y1} A{R},{R} 0 0 1 {cx + w2:.3f},{y2} '
                     f'L{cx - w2:.3f},{y2} A{R},{R} 0 0 1 {cx - w1:.3f},{y1} Z')
    return paths

SMALL = {16: dict(R=7.2, yt=4, edges=[(0, 2), (3, 5), (6, 7)]),
         32: dict(R=14, yt=9, edges=[(0, 4), (6, 9), (11, 14)])}

def mark_svg_px(scheme, size, bg=True):
    bgc, rim, body = SCHEMES[scheme]
    g = SMALL[size]
    p = mark_bands_px(size / 2, g['yt'], g['R'], g['edges'])
    rect = f'<rect width="{size}" height="{size}" fill="{bgc}"/>' if bg else ''
    return (f'<svg xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}" viewBox="0 0 {size} {size}">'
            f'{rect}<path d="{p[0]}" fill="{rim}"/><path d="{p[1]}" fill="{body}"/><path d="{p[2]}" fill="{body}"/></svg>')
