// A basket as one token: a coin in the basket's own colours, ringed by what it holds. Each holding is a
// segment of the ring in its brand's colour, as wide as its weight, so three stocks or ten read the
// same way, and the basket's symbol sits in the middle like any token's ticker.
import { BRAND_COLOR } from "../brandColors";

// the basket card themes (Cert.tsx CARD_THEMES): light, middle and dark stops, and the ink on them
// the symbol sits on the coin in white, so each theme's middle is dark enough to carry it
const THEMES = [
  { stops: ["#C5DAC5", "#5E8C78", "#293234"], ink: "#0B0C0E" },
  { stops: ["#C9A6E0", "#6E5A9E", "#241F33"], ink: "#F6F8F5" },
  { stops: ["#E3B98F", "#A0643F", "#3A2418"], ink: "#0B0C0E" },
  { stops: ["#8FB3D9", "#3F6390", "#17243A"], ink: "#F6F8F5" },
  { stops: ["#9FD3C7", "#3E8A7B", "#142A26"], ink: "#0B0C0E" },
];

const hash = (s: string) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);

/** The colour of one holding: its brand's, or for an iToken (iNVDA) its stock's, lightened toward paper. */
function legColor(t: string) {
  const inverse = /^i[A-Z]/.test(t);
  const c = BRAND_COLOR[inverse ? t.slice(1) : t] ?? "#7f8a80";
  if (!inverse) return c;
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
  const mix = (v: number, p: number) => Math.round(v + (p - v) * 0.55);
  return `rgb(${mix(r, 243)},${mix(g, 239)},${mix(b, 228)})`;
}

export function BasketToken({ symbol, parts, theme, size = 40, title }: { symbol: string; parts: { t: string; w: number }[]; theme?: number; size?: number; title?: string }) {
  const th = THEMES[(theme ?? hash(symbol)) % THEMES.length];
  const id = `bt-${symbol}-${size}`.replace(/[^a-zA-Z0-9-]/g, "");
  const r = 50;
  const ring = 9; //   ring width in a 100-unit box
  const gap = parts.length > 1 ? 2.2 : 0; // degrees between segments
  const total = parts.reduce((s, p) => s + p.w, 0) || 1;
  let at = -90;
  const arcs = parts.map((p) => {
    const sweep = (p.w / total) * 360;
    const a0 = at + gap / 2;
    const a1 = at + sweep - gap / 2;
    at += sweep;
    const rr = r - ring / 2;
    const pt = (a: number) => [50 + rr * Math.cos((a * Math.PI) / 180), 50 + rr * Math.sin((a * Math.PI) / 180)];
    const [x0, y0] = pt(a0);
    const [x1, y1] = pt(a1);
    const large = a1 - a0 > 180 ? 1 : 0;
    return { t: p.t, d: `M ${x0.toFixed(2)} ${y0.toFixed(2)} A ${rr} ${rr} 0 ${large} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}` };
  });
  const label = symbol.slice(0, 5);
  const fs = label.length <= 2 ? 30 : label.length === 3 ? 26 : label.length === 4 ? 21 : 17;
  return (
    <svg width={size} height={size} viewBox="0 0 100 100" role="img" aria-label={title ?? `${symbol}: ${parts.map((p) => `${p.t} ${p.w}%`).join(", ")}`} style={{ flex: "none", display: "block" }}>
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor={th.stops[0]} />
          <stop offset="42%" stopColor={th.stops[1]} />
          <stop offset="100%" stopColor={th.stops[2]} />
        </linearGradient>
      </defs>
      <circle cx="50" cy="50" r={r} fill="var(--bg-2)" />
      {parts.length === 1 ? (
        <circle cx="50" cy="50" r={r - ring / 2} fill="none" stroke={legColor(parts[0].t)} strokeWidth={ring} />
      ) : (
        arcs.map((a) => <path key={a.t} d={a.d} fill="none" stroke={legColor(a.t)} strokeWidth={ring} strokeLinecap="butt" />)
      )}
      <circle cx="50" cy="50" r={r - ring - 2.5} fill={`url(#${id})`} />
      <circle cx="50" cy="50" r={r - ring - 2.5} fill="none" stroke="rgba(255,255,255,0.22)" strokeWidth="1" />
      {size >= 28 && (
        <text
          x="50"
          y="50"
          textAnchor="middle"
          dominantBaseline="central"
          style={{ fontFamily: "var(--f-text), system-ui, sans-serif" }}
          fontWeight={600}
          fontSize={fs * 0.92}
          letterSpacing="0.2"
          fill="#fff"
          stroke="rgba(11,12,14,0.28)"
          strokeWidth={1.6}
          paintOrder="stroke"
        >
          {label}
        </text>
      )}
    </svg>
  );
}
