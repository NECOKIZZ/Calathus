import io, sys
from PIL import Image
import cairosvg
from cards import *
from brand import text_path

def table_svg(theme):
    dark = theme == 'dark'
    bg, txt, t2, t3, line = (('#07120c', '#f3efe4', '#b9b4a6', '#7f8a80', 'rgba(243,239,228,.14)') if dark else
                             ('#fafaf7', '#0b0c0e', '#55575b', '#8a8c90', '#e3e3de'))
    up = '#d2e39a' if dark else '#123e2b'
    W, H = 760, 300
    o = [f'<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="{W*2}" height="{H*2}" viewBox="0 0 {W} {H}"><rect width="{W}" height="{H}" fill="{bg}"/>']
    o.append(f'<text x="32" y="44" font-family="JetBrains Mono" font-size="11" letter-spacing=".9" fill="{t3}">HEDGED NVIDIA · HOLDINGS ({"DARK" if dark else "LIGHT"}) · SIMULATION</text>')
    cols = [('HOLDING', 32, 'start'), ('WEIGHT', 560, 'end'), ('CHANGE', 728, 'end')]
    for n, x, a in cols:
        o.append(f'<text x="{x}" y="86" text-anchor="{a}" font-family="JetBrains Mono" font-size="11" letter-spacing=".9" fill="{t3}">{n}</text>')
    rows = [('NVDA', 'NVIDIA', '52.4%', -4.7, False), ('iNVDA', 'Inverse NVIDIA', '47.6%', 3.2, True)]
    y = 100
    for tk, name, wt, ch, inv in rows:
        o.append(f'<rect x="32" y="{y}" width="{W-64}" height="1" fill="{line}"/>')
        cy = y + 44
        lg = logo_data('NVDA')
        ring = '#123e2b' if not dark else '#d2e39a'
        o.append(f'<clipPath id="c{tk}"><circle cx="52" cy="{cy}" r="16"/></clipPath>')
        if inv:
            o.append(f'<circle cx="52" cy="{cy}" r="19" fill="{ring}"/>')
        o.append(f'<circle cx="52" cy="{cy}" r="16" fill="#fff"/><image xlink:href="{lg}" x="36" y="{cy-16}" width="32" height="32" clip-path="url(#c{tk})"/>')
        o.append(f'<text x="84" y="{cy-3}" font-family="Inter" font-weight="600" font-size="16" fill="{txt}">{tk}</text>')
        if inv:
            o.append(f'<rect x="{90+len(tk)*10.4}" y="{cy-16}" width="28" height="17" rx="2" fill="{txt}"/><text x="{90+len(tk)*10.4+14}" y="{cy-4}" text-anchor="middle" font-family="JetBrains Mono" font-weight="600" font-size="10" fill="{bg}">−1×</text>')
        o.append(f'<text x="84" y="{cy+16}" font-family="Inter" font-size="13" fill="{t2}">{name}</text>')
        o.append(f'<text x="560" y="{cy+5}" text-anchor="end" font-family="JetBrains Mono" font-size="15" fill="{txt}">{wt}</text>')
        col = up if ch >= 0 else t2
        o.append(f'<text x="728" y="{cy+5}" text-anchor="end" font-family="JetBrains Mono" font-size="15" fill="{col}">{"+" if ch>=0 else "−"}{abs(ch):.1f}%</text>')
        y += 88
    o.append(f'<rect x="32" y="{y}" width="{W-64}" height="1" fill="{line}"/>')
    o.append(f'<text x="32" y="{y+34}" font-family="Inter" font-size="12" fill="{t3}">Weights and 26-day moves from the Calathus simulation (calathus-sim/output.txt), not live.</text>')
    o.append('</svg>')
    return Image.open(io.BytesIO(cairosvg.svg2png(bytestring=''.join(o).encode()))).convert('RGB')

a, b = table_svg('dark'), table_svg('light')
c = Image.new('RGB', (a.size[0], a.size[1]*2)); c.paste(a, (0, 0)); c.paste(b, (0, a.size[1])); c.save(sys.argv[1])
