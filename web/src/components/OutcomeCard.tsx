// An outcome token's card, drawn as one SVG so it looks the same everywhere (and renders to a PNG).
//
// The odds are the picture: a ring that fills to the price, with the price in the middle and today's
// move under it. The token's symbol runs along the foot in mono, sized to fit whatever its length.
// Yes is the night card with a lime ring; No is the same card on paper with a forest ring, the way
// an iToken turns its stock's card over. The asset's own colour glows faintly behind the ring.
import type { CSSProperties } from "react";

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

const cents = (x: number) => (x * 100 < 10 ? (x * 100).toFixed(1) : String(Math.round(x * 100)));

/** The card's drawing alone: `logo` is the asset's image (a URL or data URI). */
export function OutcomeSvg({ o, chance, move, logo, size = "md", weight }: { o: OutcomeCardSide; chance: number | null | undefined; move?: number | null; logo?: string; size?: CardSize; weight?: number }) {
  const d = OUT_DIM[size];
  const no = o.side !== 0;
  const id = `oc-${o.symbol.replace(/[^A-Za-z0-9]/g, "")}-${size}`;
  const ink = no ? BRAND.ink : BRAND.paper;
  const soft = no ? "rgba(11,12,14,0.5)" : "rgba(243,239,228,0.55)";
  const ringOn = no ? BRAND.forest : BRAND.lime;
  const ringOff = no ? "rgba(18,62,43,0.12)" : "rgba(243,239,228,0.1)";
  const glow = (o.asset && ASSET_COLOR[o.asset]) || (no ? BRAND.forest : BRAND.lime);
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
  const tag = /^(yes|no)$/i.test(o.sideName) ? o.sideName.toUpperCase() : o.sideName.slice(0, 4).toUpperCase();
  const up = move != null && move >= 0;

  return (
    <svg width={d.w} height={d.h} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${o.symbol}, ${p === null ? "no price" : `${cents(p)} cents`}`} style={{ display: "block" }}>
      <defs>
        <linearGradient id={`${id}-bg`} x1="0" y1="0" x2="0.35" y2="1">
          {no ? (
            <>
              <stop offset="0" stopColor="#f7f4ec" />
              <stop offset="1" stopColor="#e9e3d3" />
            </>
          ) : (
            <>
              <stop offset="0" stopColor="#0f2a1d" />
              <stop offset="1" stopColor={BRAND.night} />
            </>
          )}
        </linearGradient>
        <radialGradient id={`${id}-glow`} cx="0.5" cy="0.42" r="0.55">
          <stop offset="0" stopColor={glow} stopOpacity={no ? 0.22 : 0.3} />
          <stop offset="1" stopColor={glow} stopOpacity="0" />
        </radialGradient>
        <clipPath id={`${id}-clip`}>
          <rect width={W} height={H} rx="24" />
        </clipPath>
        <clipPath id={`${id}-logo`}>
          <circle cx={W - 29} cy="29" r="11" />
        </clipPath>
      </defs>
      <g clipPath={`url(#${id}-clip)`}>
        <rect width={W} height={H} fill={`url(#${id}-bg)`} />
        <rect width={W} height={H} fill={`url(#${id}-glow)`} />
        {/* fine horizontal lines, like a printed ticket */}
        {Array.from({ length: 26 }, (_, i) => (
          <line key={i} x1="0" x2={W} y1={12 * i + 6} y2={12 * i + 6} stroke={no ? "rgba(11,12,14,0.035)" : "rgba(243,239,228,0.03)"} />
        ))}
      </g>
      <rect x="0.5" y="0.5" width={W - 1} height={H - 1} rx="23.5" fill="none" stroke={no ? "rgba(11,12,14,0.14)" : "rgba(243,239,228,0.16)"} />

      {/* top: the side, and the asset */}
      {!sm && (
        <g>
          <rect x="18" y="18" width={tag.length * 9 + 16} height="22" rx="11" fill={no ? BRAND.forest : BRAND.lime} />
          <text x={18 + (tag.length * 9 + 16) / 2} y="33.5" textAnchor="middle" fontFamily="'JetBrains Mono', monospace" fontWeight="700" fontSize="11.5" letterSpacing="0.6" fill={no ? BRAND.paper : BRAND.forest}>
            {tag}
          </text>
          {weight !== undefined && (
            <text x={18 + tag.length * 9 + 26} y="33.5" fontFamily="'JetBrains Mono', monospace" fontWeight="500" fontSize="11.5" fill={soft}>
              {weight}%
            </text>
          )}
          {logo ? (
            <g>
              <circle cx={W - 29} cy="29" r="12.5" fill={no ? BRAND.ink : BRAND.paper} />
              <image href={logo} x={W - 40} y="18" width="22" height="22" clipPath={`url(#${id}-logo)`} />
            </g>
          ) : (
            <circle cx={W - 29} cy="29" r="11" fill="none" stroke={soft} />
          )}
        </g>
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
        <text x={cx} y={cy + 38} textAnchor="middle" fontFamily="'JetBrains Mono', monospace" fontWeight="500" fontSize="11" fill={move == null || settled ? soft : up ? (no ? BRAND.forest : BRAND.lime) : no ? "#8a5a3c" : "#e9a38a"}>
          {settled ? "SETTLED" : move == null ? "" : `${up ? "▲" : "▼"} ${Math.abs(move * 100).toFixed(1)}¢`}
        </text>
      )}

      {/* the name, and its day */}
      <text x={sm ? cx : 22} y={sm ? 274 : 270} textAnchor={sm ? "middle" : "start"} fontFamily="'Archivo Black', 'Inter', sans-serif" fontSize={namePx} fill={ink} letterSpacing="-0.4">
        {name}
      </text>
      {!sm && day && (
        <text x="22" y="292" fontFamily="'JetBrains Mono', monospace" fontWeight="500" fontSize="11" letterSpacing="1.2" fill={soft}>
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
