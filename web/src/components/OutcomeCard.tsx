// An outcome token's card, drawn as one SVG so it looks the same everywhere (and renders to a PNG).
//
// The odds are the picture: a ring that fills to the price, with the price in the middle and today's
// move under it. The token's symbol runs along the foot in mono, sized to fit whatever its length.
// The background is the stock card's own: Yes runs from black through the asset's colour to light,
// like a stock; No is turned over the way an iToken is, from paper through the colour to dark.
import type { CSSProperties } from "react";
import { CARD_COLOR } from "../cardColors";

export interface OutcomeCardSide {
  symbol: string;
  question: string;
  sideName: string;
  side: number;
  asset: string | null;
  settleTime: number;
  payout: number | null;
}

export type CardSize = "lg" | "md" | "sm";
export const OUT_DIM: Record<CardSize, { w: number; h: number }> = {
  lg: { w: 218, h: 312 },
  md: { w: 150, h: 215 },
  sm: { w: 104, h: 149 },
};

const W = 218;
const H = 312;
const BRAND = { forest: "#123e2b", lime: "#d2e39a", paper: "#f3efe4", night: "#07120c", ink: "#0b0c0e" };
const ASSET_COLOR: Record<string, string> = { BTC: "#F7931A", ETH: "#627EEA", HYPE: "#50D2C1", SOL: "#9945FF" };
const hex = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const mix = (a: string, b: string, k: number) =>
  "#" + hex(a).map((v, i) => Math.round(v + (hex(b)[i] - v) * k).toString(16).padStart(2, "0")).join("");

/** The stock card's glow (Cert.tsx `glow` / `glowInv`), as SVG: a vertical blend and soft colour
 *  pools, blurred. Positions are fractions of the card. */
function glowOf(c: string, l: string, no: boolean) {
  const dark = mix(c, "#0b0c0e", 0.62);
  return no
    ? {
        stops: [[0, BRAND.paper], [0.36, BRAND.paper], [0.5, mix(c, BRAND.paper, 0.55)], [0.66, c], [0.74, c], [1, dark]] as [number, string][],
        pools: [[0.28, 0.66, 0.38, 0.2, c], [0.7, 0.58, 0.3, 0.26, c], [0.64, 0.88, 0.34, 0.16, dark]] as [number, number, number, number, string][],
        blur: 7,
      }
    : {
        stops: [[0, "#000000"], [0.2, "#000000"], [0.48, c], [0.6, c], [0.82, l], [1, l]] as [number, string][],
        pools: [[0.28, 0.52, 0.38, 0.22, c], [0.66, 0.4, 0.3, 0.34, c], [0.64, 0.74, 0.34, 0.16, l], [0.3, 0.8, 0.28, 0.14, l]] as [number, number, number, number, string][],
        blur: 9,
      };
}

const cents = (x: number) => (x * 100 < 10 ? (x * 100).toFixed(1) : String(Math.round(x * 100)));

/** The card's drawing alone: `logo` is the asset's image (a URL or data URI). */
export function OutcomeSvg({ o, chance, move, logo, size = "md", weight }: { o: OutcomeCardSide; chance: number | null | undefined; move?: number | null; logo?: string; size?: CardSize; weight?: number }) {
  const d = OUT_DIM[size];
  const no = o.side !== 0;
  const id = `oc-${o.symbol.replace(/[^A-Za-z0-9]/g, "")}-${size}`;
  const c = (o.asset && (CARD_COLOR[o.asset]?.c ?? ASSET_COLOR[o.asset])) || "#4FAE12";
  const l = (o.asset && CARD_COLOR[o.asset]?.l) || mix(c, "#ffffff", 0.82);
  const g = glowOf(c, l, no);
  // the ring and price sit where the card turns to its colour; the name sits on its foot, which is
  // light on a Yes card and dark on a No card
  const ink = no ? BRAND.ink : "#ffffff";
  const soft = no ? "rgba(11,12,14,0.62)" : "rgba(255,255,255,0.78)";
  const ringOn = no ? BRAND.ink : "#ffffff";
  const ringOff = no ? "rgba(11,12,14,0.16)" : "rgba(255,255,255,0.22)";
  const footInk = no ? BRAND.paper : BRAND.ink;
  const footSoft = no ? "rgba(243,239,228,0.72)" : "rgba(11,12,14,0.62)";
  const settled = o.payout !== null;
  const p = settled ? o.payout! : chance ?? null;
  const sm = size === "sm";

  // the ring
  const cx = W / 2;
  const cy = sm ? 128 : 126;
  const r = sm ? 74 : 64;
  const circ = 2 * Math.PI * r;
  const fill = p === null ? 0 : Math.max(0, Math.min(1, p));

  // the name along the foot, big, with its day small under it: yBTC44.8K over 23 DEC. Archivo Black
  // runs about 0.7 em a character, so the name is sized to fit whatever its length.
  const cut = o.symbol.lastIndexOf("-");
  const name = cut > 0 ? o.symbol.slice(0, cut) : o.symbol;
  const day = cut > 0 ? o.symbol.slice(cut + 1).replace(/^(\d+)([A-Z]{3})(\d*)$/, (_, dd, mm, hh) => `${dd} ${mm}${hh ? ` · ${hh}:00` : ""}`) : "";
  const room = W - 2 * 22;
  const namePx = Math.min(sm ? 30 : 26, room / (name.length * 0.7));
  const up = move != null && move >= 0;

  return (
    <svg width={d.w} height={d.h} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${o.symbol}, ${p === null ? "no price" : `${cents(p)} cents`}`} style={{ display: "block" }}>
      <defs>
        <linearGradient id={`${id}-bg`} x1="0" y1="0" x2="0" y2="1">
          {g.stops.map(([at, col]) => (
            <stop key={at} offset={at} stopColor={col} />
          ))}
        </linearGradient>
        {g.pools.map(([, , , , col], i) => (
          <radialGradient key={i} id={`${id}-p${i}`}>
            <stop offset="0" stopColor={col} />
            <stop offset="1" stopColor={col} stopOpacity="0" />
          </radialGradient>
        ))}
        <filter id={`${id}-blur`} x="-20%" y="-20%" width="140%" height="140%">
          <feGaussianBlur stdDeviation={g.blur} />
        </filter>
        <filter id={`${id}-grain`} x="0" y="0" width="100%" height="100%">
          <feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="2" stitchTiles="stitch" />
          <feColorMatrix type="saturate" values="0" />
        </filter>
        <clipPath id={`${id}-clip`}>
          <rect width={W} height={H} rx="24" />
        </clipPath>
        <clipPath id={`${id}-logo`}>
          <circle cx={W - 32} cy="32" r="15" />
        </clipPath>
        <clipPath id={`${id}-wm`}>
          <circle cx={W + 38 - 85} cy={118 + 85} r={170 * 0.41} />
        </clipPath>
        <filter id={`${id}-mono`}>
          {no ? (
            <feColorMatrix type="matrix" values="0.42 0.83 0.15 0 -0.2  0.42 0.83 0.15 0 -0.2  0.42 0.83 0.15 0 -0.2  0 0 0 1 0" />
          ) : (
            <feColorMatrix type="matrix" values="-0.53 -1.06 -0.19 0 1.6  -0.53 -1.06 -0.19 0 1.6  -0.53 -1.06 -0.19 0 1.6  0 0 0 1 0" />
          )}
        </filter>
      </defs>
      <g clipPath={`url(#${id}-clip)`}>
        <rect width={W} height={H} fill={no ? BRAND.paper : "#000000"} />
        <g filter={`url(#${id}-blur)`}>
          <rect x="-30" y="-30" width={W + 60} height={H + 60} fill={`url(#${id}-bg)`} />
          {g.pools.map(([x, y, rx, ry], i) => (
            <ellipse key={i} cx={x * W} cy={y * H} rx={rx * W} ry={ry * H} fill={`url(#${id}-p${i})`} />
          ))}
        </g>
        {/* the asset's logo as a tilted watermark, where the stock card has it */}
        {logo && (
          <g clipPath={`url(#${id}-wm)`} opacity={no ? 0.1 : 0.2} style={{ mixBlendMode: no ? "multiply" : "screen" }}>
            <image href={logo} x={W + 38 - 170} y="118" width="170" height="170" filter={`url(#${id}-mono)`} transform={`rotate(-14 ${W + 38 - 85} ${118 + 85})`} />
          </g>
        )}
        <rect width={W} height={H} filter={`url(#${id}-grain)`} opacity={no ? 0.12 : 0.22} style={{ mixBlendMode: "overlay" }} />
      </g>
      <rect x="0.5" y="0.5" width={W - 1} height={H - 1} rx="23.5" fill="none" stroke={no ? "rgba(11,12,14,0.12)" : "rgba(255,255,255,0.16)"} />
      <rect x="8" y="8" width={W - 16} height={H - 16} rx="16" fill="none" stroke={no ? "rgba(11,12,14,0.18)" : "rgba(255,255,255,0.26)"} />

      {/* top: the Calathus mark, and the token's logo (the y or n in its name already says the side) */}
      <g transform="translate(15 13) scale(0.3)">
        <path fill={no ? BRAND.forest : BRAND.lime} d="M8,29 L92,29 A42,42 0 0 1 90.552,39.933 L9.448,39.933 A42,42 0 0 1 8,29 Z" />
        <path fill={no ? BRAND.ink : "#ffffff"} d="M10.978,44.533 L89.022,44.533 A42,42 0 0 1 82.612,55.467 L17.388,55.467 A42,42 0 0 1 10.978,44.533 Z" />
        <path fill={no ? BRAND.ink : "#ffffff"} d="M21.736,60.067 L78.264,60.067 A42,42 0 0 1 21.736,60.067 Z" />
      </g>
      {weight !== undefined && !sm && (
        <text x="44" y="31" fontFamily="'JetBrains Mono', monospace" fontWeight="600" fontSize="10" fill={soft}>
          {weight}%
        </text>
      )}
      {logo ? (
        <g>
          <circle cx={W - 32} cy="32" r="17" fill={no ? "rgba(11,12,14,0.22)" : "rgba(255,255,255,0.25)"} />
          <circle cx={W - 32} cy="32" r="15" fill="#ffffff" />
          <image href={logo} x={W - 47} y="17" width="30" height="30" clipPath={`url(#${id}-logo)`} />
        </g>
      ) : (
        <circle cx={W - 32} cy="32" r="15" fill="none" stroke={soft} />
      )}

      {/* the odds */}
      <circle cx={cx} cy={cy} r={r} fill="none" stroke={ringOff} strokeWidth={sm ? 9 : 7} />
      {fill > 0 && (
        <circle
          cx={cx}
          cy={cy}
          r={r}
          fill="none"
          stroke={ringOn}
          strokeWidth={sm ? 9 : 7}
          strokeLinecap="round"
          strokeDasharray={`${circ * fill} ${circ}`}
          transform={`rotate(-90 ${cx} ${cy})`}
        />
      )}
      <text x={cx} y={cy + (sm ? 20 : 14)} textAnchor="middle" fontFamily="'Instrument Serif', Georgia, serif" fontSize={sm ? 64 : 58} fill={ink} letterSpacing="-1">
        {p === null ? "—" : settled ? `$${o.payout!.toFixed(0)}` : cents(p)}
        {p !== null && !settled && (
          <tspan fontSize={sm ? 30 : 26} dx="2" fill={soft}>
            ¢
          </tspan>
        )}
      </text>
      {!sm && (
        <text x={cx} y={cy + 38} textAnchor="middle" fontFamily="'JetBrains Mono', monospace" fontWeight="500" fontSize="11" fill={soft}>
          {settled ? "SETTLED" : move == null ? "" : `${up ? "▲" : "▼"} ${Math.abs(move * 100).toFixed(1)}¢`}
        </text>
      )}

      {/* the name, and its day */}
      <text x={sm ? cx : 22} y={sm ? 274 : 270} textAnchor={sm ? "middle" : "start"} fontFamily="'Archivo Black', 'Inter', sans-serif" fontSize={namePx} fill={footInk} letterSpacing="-0.4">
        {name}
      </text>
      {!sm && day && (
        <text x="22" y="292" fontFamily="'JetBrains Mono', monospace" fontWeight="500" fontSize="11" letterSpacing="1.2" fill={footSoft}>
          {day}
        </text>
      )}
    </svg>
  );
}

/** The card as a clickable tile in the app. */
export function OutcomeTile(p: { o: OutcomeCardSide; chance: number | null | undefined; move?: number | null; logo?: string; size?: CardSize; weight?: number; style?: CSSProperties; onClick?: () => void }) {
  const d = OUT_DIM[p.size ?? "md"];
  return (
    <div className="ocard" onClick={p.onClick} style={{ width: d.w, height: d.h, cursor: p.onClick ? "pointer" : undefined, ...p.style }}>
      <OutcomeSvg {...p} />
    </div>
  );
}
