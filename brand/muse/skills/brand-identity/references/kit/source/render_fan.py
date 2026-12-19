"""Sample video: the hero's hand of five stock cards, dealt into a fan, swaying in 3D, the middle card
lifting and turning once to show the Calathus back. Software-rendered (perspective-warped card faces),
so it runs anywhere with numpy, Pillow and ffmpeg. Usage: python3 render_fan.py OUT_DIR
"""
import math, os, subprocess, sys
import numpy as np
from PIL import Image, ImageFilter, ImageDraw
sys.path.insert(0, os.path.dirname(__file__))
from aurora import aurora
from brand import text_path, C
import cairosvg, io

OUT = sys.argv[1] if len(sys.argv) > 1 else 'out3d'
TEX = sys.argv[2] if len(sys.argv) > 2 else 'kit3d/textures'
W, H, FPS, DUR = 1600, 900, 30, 8.0
HAND = os.environ.get('CARDS_HAND', 'NVDA,MSFT,TSLA,GOOGL,SPY').split(',')  # e.g. NVDA,iNVDA,TSLA,iTSLA,MSFT
K = 1.2                       # card scale: 218 x 312 px -> 262 x 374
CW, CH = 218 * K, 312 * K
F, D = 1700.0, 1700.0         # focal length and camera distance, px
CX, CY = 1010, 470            # fan centre on screen


def ease(t):
    t = min(max(t, 0), 1)
    return 1 - (1 - t) ** 3


def ease_io(t):
    t = min(max(t, 0), 1)
    return 3 * t * t - 2 * t * t * t


def rotY(a):
    c, s = math.cos(a), math.sin(a)
    return np.array([[c, 0, s], [0, 1, 0], [-s, 0, c]])


def rotZ(a):
    c, s = math.cos(a), math.sin(a)
    return np.array([[c, -s, 0], [s, c, 0], [0, 0, 1]])


def homography(src, dst):
    """Coefficients for PIL PERSPECTIVE: maps output (dst) pixels back to input (src) pixels."""
    A, b = [], []
    for (x, y), (u, v) in zip(dst, src):
        A.append([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.append(u)
        A.append([0, 0, 0, x, y, 1, -v * x, -v * y]); b.append(v)
    return np.linalg.solve(np.array(A, float), np.array(b, float))


fronts = {t: Image.open(f'{TEX}/{t}-front.png').convert('RGBA') for t in HAND}
back = Image.open(f'{TEX}/card-back.png').convert('RGBA')
# the back texture has square corners; round them like the fronts
m = Image.new('L', back.size, 0)
ImageDraw.Draw(m).rounded_rectangle((0, 0, back.size[0] - 1, back.size[1] - 1), radius=22 * back.size[0] / 218, fill=255)
back.putalpha(m)
back_m = back.transpose(Image.FLIP_LEFT_RIGHT)
# inverse cards (iNVDA) turn over to the paper back
backp = Image.open(f'{TEX}/card-back-paper.png').convert('RGBA') if os.path.exists(f'{TEX}/card-back-paper.png') else back
backp_m = backp.transpose(Image.FLIP_LEFT_RIGHT)

bg = aurora(W, H, seed=3, layout='low', strength=0.75, slope=0.3).convert('RGBA')

# static type: label top-left, headline that fades in at the end
def overlay_svg(alpha_head):
    d1, _ = text_path('The market,', 'InstrumentSerif-Regular.ttf', 92, 80, 330, -0.025)
    d2, _ = text_path('by the basket', 'InstrumentSerif-Italic.ttf', 92, 80, 420, -0.025)
    dw, _ = text_path('Calathus', 'InstrumentSerif-Regular.ttf', 40, 80, 836, -0.025)
    s = (f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}">'
         f'<text x="80" y="96" font-family="JetBrains Mono" font-size="16" letter-spacing="1.3" fill="{C["paper2"]}">CALATHUS · STOCK CARDS</text>'
         f'<rect x="80" y="118" width="1440" height="1" fill="{C["paper"]}" fill-opacity="0.16"/>'
         f'<g opacity="{alpha_head:.3f}"><path d="{d1}" fill="{C["paper"]}"/><path d="{d2}" fill="{C["lime"]}"/></g>'
         f'<path d="{dw}" fill="{C["paper"]}"/>'
         f'<text x="1520" y="830" text-anchor="end" font-family="JetBrains Mono" font-size="14" letter-spacing="1" fill="{C["muted"]}">ILLUSTRATION · SAMPLE PRICES</text></svg>')
    return Image.open(io.BytesIO(cairosvg.svg2png(bytestring=s.encode()))).convert('RGBA')

ov_cache = {}


def card_state(i, t):
    off = i - 2
    deal = ease((t - 0.15 - abs(off) * 0.07) / 1.0)
    rot = math.radians(off * 7)
    ty = abs(off) * 18 * K
    x = off * 130 * K
    y = ty + (1 - deal) * 380
    z = -abs(off) * 12
    scale = 0.9 + 0.1 * deal
    spin = 0.0
    alpha = deal
    if i == 2:
        lift = ease_io((t - 3.0) / 0.6) * (1 - ease_io((t - 5.8) / 0.7))
        spin = 2 * math.pi * ease_io((t - 3.5) / 2.0)
        y -= 70 * lift
        z += 220 * lift
        rot *= (1 - lift)
        scale *= 1 + 0.04 * lift
    return x, y, z, rot, spin, scale, alpha


def frame(t):
    img = bg.copy()
    sway = math.radians(14) * math.sin(2 * math.pi * (t - 1.2) / 6.0) * ease((t - 1.2) / 1.2)
    Ry = rotY(sway)
    cards = []
    for i, tk in enumerate(HAND):
        x, y, z, rot, spin, scale, alpha = card_state(i, t)
        if alpha <= 0.001:
            continue
        R = Ry @ rotY(spin) @ rotZ(-rot)  # screen y points down, so negate z-rotation
        pos = Ry @ np.array([x, y, z])
        corners = np.array([[-CW / 2, -CH / 2, 0], [CW / 2, -CH / 2, 0], [CW / 2, CH / 2, 0], [-CW / 2, CH / 2, 0]]) * scale
        wc = corners @ R.T + pos
        n = R @ np.array([0, 0, 1.0])
        front = n[2] > 0
        pts = [(CX + F * p[0] / (D - p[2]), CY + F * p[1] / (D - p[2])) for p in wc]
        shade = 0.82 + 0.18 * max(0, abs(n[2]))
        cards.append((z, tk, pts, front, shade, alpha))  # stack order as on the site: middle on top
    cards.sort(key=lambda c: c[0])
    for zc, tk, pts, front, shade, alpha in cards:
        tex = fronts[tk] if front else (backp_m if tk.startswith('i') else back_m)
        tw, th = tex.size
        src = [(0, 0), (tw, 0), (tw, th), (0, th)]
        xs, ys = [p[0] for p in pts], [p[1] for p in pts]
        x0, y0 = int(max(min(xs) - 2, 0)), int(max(min(ys) - 2, 0))
        x1, y1 = int(min(max(xs) + 2, W)), int(min(max(ys) + 2, H))
        if x1 <= x0 or y1 <= y0:
            continue
        local = [(p[0] - x0, p[1] - y0) for p in pts]
        co = homography(src, local)
        warped = tex.transform((x1 - x0, y1 - y0), Image.PERSPECTIVE, tuple(co), Image.BICUBIC)
        if shade < 0.999:
            r, g, b, a = warped.split()
            rgb = Image.merge('RGB', (r, g, b)).point(lambda v: v * shade)
            warped = Image.merge('RGBA', (*rgb.split(), a))
        a = warped.split()[3].point(lambda v: v * alpha)
        # soft contact shadow, light from the top left
        sh = Image.new('RGBA', warped.size, (0, 0, 0, 0))
        sh.putalpha(a.point(lambda v: v * 0.55))
        pad = 40
        shl = Image.new('RGBA', (sh.size[0] + 2 * pad, sh.size[1] + 2 * pad), (0, 0, 0, 0))
        shl.alpha_composite(sh, (pad, pad))
        shl = shl.filter(ImageFilter.GaussianBlur(14))
        img.paste((0, 0, 0, 255), (x0 - pad + 10, y0 - pad + 18, x0 - pad + 10 + shl.size[0], y0 - pad + 18 + shl.size[1]), shl.split()[3])
        warped.putalpha(a)
        img.alpha_composite(warped, (x0, y0))
    ha = ease((t - 6.4) / 0.8)
    key = round(ha, 2)
    if key not in ov_cache:
        ov_cache[key] = overlay_svg(key)
    img.alpha_composite(ov_cache[key])
    return img.convert('RGB')


if __name__ == '__main__':
    os.makedirs(OUT, exist_ok=True)
    fdir = os.path.join(OUT, 'frames')
    os.makedirs(fdir, exist_ok=True)
    n = int(DUR * FPS)
    for k in range(n):
        frame(k / FPS).save(f'{fdir}/{k:04d}.png')
    mp4 = os.path.join(OUT, 'calathus-cards-fan-1600x900.mp4')
    subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', '-framerate', str(FPS), '-i', f'{fdir}/%04d.png',
                    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18', '-movflags', '+faststart', mp4], check=True)
    gif = os.path.join(OUT, 'calathus-cards-fan-800x450.gif')
    subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', '-framerate', str(FPS), '-i', f'{fdir}/%04d.png', '-vf',
                    'fps=20,scale=800:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128[p];[b][p]paletteuse=dither=sierra2_4a',
                    gif], check=True)
    for s in (1.0, 2.5, 4.5, 7.5):
        frame(s).save(os.path.join(OUT, f'still-{s:.1f}s.png'))
    print('done', mp4, gif)
