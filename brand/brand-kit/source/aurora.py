"""Calathus aurora: warm, quiet curtains in forest, lime and paper.
Not Hyperliquid mint or Bounce teal: hues stay on the yellow-green side (lime #d2e39a),
the body is a muted forest, the crest is warm paper. Peak strength is kept low (no neon).
"""
import numpy as np
from PIL import Image


def hex2rgb(h):
    h = h.lstrip('#')
    return np.array([int(h[i:i + 2], 16) for i in (0, 2, 4)], dtype=np.float32) / 255.0


NIGHT_TOP = hex2rgb('#040b07')
NIGHT_BOT = hex2rgb('#081810')
LIME = hex2rgb('#d2e39a')
FOREST_LIT = hex2rgb('#5f8c63')   # forest #123e2b lifted so it reads on night
PAPER = hex2rgb('#efe7d2')


def smooth_noise(n, scale, rng, octaves=3):
    """1D value noise of length n, features about `scale` px wide."""
    out = np.zeros(n, np.float32)
    amp, tot = 1.0, 0.0
    for o in range(octaves):
        s = max(2, int(scale / (2 ** o)))
        k = n // s + 3
        pts = rng.random(k).astype(np.float32)
        x = np.arange(n) / s
        i = np.floor(x).astype(int)
        f = x - i
        f = f * f * (3 - 2 * f)
        out += amp * (pts[i] * (1 - f) + pts[i + 1] * f)
        tot += amp
        amp *= 0.5
    return out / tot


def curtain(w, h, rng, cy, amp, wl, thick, rise, strength, phase=0.0):
    x = np.arange(w, dtype=np.float32)
    L = w * (0.9 + rng.random() * 0.5)
    slope = getattr(curtain, 'slope', 0.0)
    yc = (cy * h - slope * h * (x / w - 0.5) + amp * h * np.sin(2 * np.pi * x / L + phase)
          + 0.35 * amp * h * np.sin(2 * np.pi * x / (L * 0.37) + phase * 1.7)
          + (smooth_noise(w, w / 6, rng) - 0.5) * amp * h * 0.6)
    y = np.arange(h, dtype=np.float32)[:, None]
    d = y - yc[None, :]                       # >0 below the edge, <0 above
    below = np.exp(-(np.clip(d, 0, None) / (thick * h)) ** 2)
    above = np.exp(np.clip(d, None, 0) / (rise * h))
    prof = np.where(d > 0, below, above)
    edge = np.exp(-(d / (thick * h * 0.9)) ** 2)          # bright lower hem
    glow = np.exp(-((d + rise * h * 0.4) / (rise * h * 1.4)) ** 2) * 0.35  # broad haze
    # vertical rays: soft stripes along x, constant along y
    rays = 0.72 + 0.28 * smooth_noise(w, max(10, w / 90), rng, octaves=2)
    env = 0.25 + 0.75 * smooth_noise(w, w / 2.5, rng, octaves=2) ** 1.4
    inten = (prof * rays[None, :] + edge * 0.55 + glow) * env[None, :] * strength
    # height above the edge (0 at edge, 1 high up) picks the colour
    t = np.clip(-d / (rise * h * 2.2), 0, 1)
    return inten, t


def aurora(w, h, seed=7, layout='wide', strength=1.0, horizon=0.0, slope=0.25):
    curtain.slope = slope
    rng = np.random.default_rng(seed)
    yy = np.linspace(0, 1, h, dtype=np.float32)[:, None, None]
    img = NIGHT_TOP * (1 - yy) + NIGHT_BOT * yy
    img = np.broadcast_to(img, (h, w, 3)).copy()

    if layout == 'wide':
        specs = [  # cy, amp, wl, thick, rise, strength
            (0.66, 0.09, 0, 0.060, 0.30, 0.62),
            (0.50, 0.06, 0, 0.050, 0.20, 0.34),
        ]
    elif layout == 'square':
        specs = [
            (0.72, 0.05, 0, 0.060, 0.30, 0.60),
            (0.56, 0.04, 0, 0.050, 0.20, 0.30),
        ]
    else:  # 'low' : curtains kept to the right/bottom, room for type top-left
        specs = [
            (0.72, 0.08, 0, 0.060, 0.28, 0.62),
            (0.86, 0.05, 0, 0.050, 0.18, 0.32),
        ]

    for i, (cy, amp, wl, thick, rise, st) in enumerate(specs):
        inten, t = curtain(w, h, rng, cy, amp, wl, thick, rise, st * strength,
                           phase=rng.random() * 6.28)
        t = t[..., None]
        # lime at the lower edge, forest in the body, a breath of paper at the crest
        col = np.where(t < 0.35,
                       LIME * (1 - t / 0.35) + FOREST_LIT * (t / 0.35),
                       FOREST_LIT * (1 - (t - 0.35) / 0.65) + PAPER * ((t - 0.35) / 0.65) * 0.6
                       + FOREST_LIT * 0.0)
        a = inten[..., None]
        # screen blend keeps it soft
        img = 1 - (1 - img) * (1 - col * a * 0.85)

    # faint warm horizon glow
    if horizon:
        g = np.exp(-((1 - yy) / 0.25) ** 2) * horizon
        img = 1 - (1 - img) * (1 - PAPER * g * 0.12)

    # vignette
    xx = np.linspace(-1, 1, w, dtype=np.float32)[None, :]
    yv = np.linspace(-1, 1, h, dtype=np.float32)[:, None]
    vig = 1 - 0.28 * np.clip((xx ** 2 * 0.6 + yv ** 2 * 0.8), 0, 1.2)
    img = img * vig[..., None]

    img = np.clip(img, 0, 1) * 255
    img += rng.normal(0, 1.4, img.shape)       # grain against banding
    return Image.fromarray(np.clip(img, 0, 255).astype(np.uint8), 'RGB')


if __name__ == '__main__':
    import sys
    aurora(1600, 900, layout='wide', horizon=1).save(sys.argv[1] if len(sys.argv) > 1 else 'aurora_test.png')
