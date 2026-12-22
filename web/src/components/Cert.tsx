// Cards, built the way IndX builds its ETF cards: a diagonal three-stop gradient from one of five
// themes, a hairline white border, a deep shadow, the mark in a small dark square top-right, the name
// at the top, real logos and the number at the bottom. Stocks use the same card with their own logo.
import type { CSSProperties } from "react";
import { useState } from "react";
import { BASKETS, STOCKS, logoOf, usd, type Basket } from "../data";
import { hasIToken, iTokenOf, isIToken, useITokens } from "../itokenView";
import { Mark, go, Shimmer } from "./shared";
import { BRAND_COLOR } from "../brandColors";
import { CARD_COLOR } from "../cardColors";
import { SHOW_STOCKS, showIToken, showThemeIndex, useShowcase } from "../showcase";

/** IndX's card themes: gradient stops and the ink that reads on them. */
export const CARD_THEMES = [
  { stops: ["#C5DAC5", "#5E8C78", "#293234"], ink: "#0B0C0E" },
  { stops: ["#C9A6E0", "#6E5A9E", "#241F33"], ink: "#F6F8F5" },
  { stops: ["#E3B98F", "#A0643F", "#3A2418"], ink: "#0B0C0E" },
  { stops: ["#8FB3D9", "#3F6390", "#17243A"], ink: "#F6F8F5" },
  { stops: ["#9FD3C7", "#3E8A7B", "#142A26"], ink: "#0B0C0E" },
] as const;

export const basketThemeIndex = (b: Basket) => {
  const i = BASKETS.indexOf(b);
  return (i >= 0 ? i : showThemeIndex(b)) % CARD_THEMES.length;
};

type CardTheme = { stops: readonly [string, string, string] | readonly string[]; ink: string };

// ---- a stock's card from its own brand colour, in IndX's three-stop structure
const hex = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const toHex = (c: number[]) => "#" + c.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, "0")).join("");
const mix = (a: string, b: string, k: number) => toHex(hex(a).map((v, i) => v + (hex(b)[i] - v) * k));
const lum = (h: string) => {
  const [r, g, b] = hex(h).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

export function brandTheme(t: string): CardTheme {
  const c = BRAND_COLOR[t] ?? "#5E8C78";
  const L = lum(c);
  if (L < 0.03) return { stops: [mix(c, "#ffffff", 0.34), mix(c, "#ffffff", 0.1), "#000000"], ink: "#F6F8F5" }; // graphite for black brands
  if (L > 0.42) return { stops: [mix(c, "#ffffff", 0.45), c, mix(c, "#000000", 0.32)], ink: "#0B0C0E" }; //       light brands: dark ink
  return { stops: [mix(c, "#ffffff", 0.24), c, mix(c, "#000000", 0.58)], ink: "#F6F8F5" }; //                      mid and deep: white ink
}

type Size = "lg" | "md" | "sm";
// IndX's card is 132 × 172; these keep its proportions at web sizes
const DIM: Record<Size, { w: number; h: number; r: number; pad: number; name: number; num: number; logo: number; badge: number }> = {
  lg: { w: 236, h: 308, r: 26, pad: 20, name: 19, num: 38, logo: 34, badge: 30 },
  md: { w: 176, h: 230, r: 22, pad: 16, name: 15, num: 28, logo: 26, badge: 24 },
  sm: { w: 120, h: 156, r: 18, pad: 12, name: 12.5, num: 18, logo: 20, badge: 20 },
};

function Badge({ px, r }: { px: number; r: number }) {
  return (
    <span style={{ position: "absolute", right: r, top: r, width: px, height: px, borderRadius: px * 0.32, background: "rgba(11,12,14,0.82)", color: "#C5DAC5", display: "grid", placeItems: "center", zIndex: 2 }}>
      <Mark size={px * 0.62} accent="#d2e39a" />
    </span>
  );
}

function Logo({ t, px, ring }: { t: string; px: number; ring: string }) {
  const src = logoOf(t);
  return (
    <span style={{ width: px + 4, height: px + 4, borderRadius: "50%", border: `2px solid ${ring}`, background: "#EEF2ED", overflow: "hidden", display: "inline-grid", placeItems: "center", flex: "none" }}>
      {src ? <img src={src} alt={t} width={px} height={px} style={{ borderRadius: "50%" }} /> : <span style={{ fontSize: px * 0.3, fontWeight: 700, color: "#0B0C0E" }}>{t.slice(0, 4)}</span>}
    </span>
  );
}

function Card({
  theme,
  size,
  name,
  logos,
  big,
  sub,
  style,
  onClick,
}: {
  theme: number | CardTheme;
  size: Size;
  name: string;
  logos: string[];
  big: string;
  sub?: string;
  style?: CSSProperties;
  onClick?: () => void;
}) {
  const t = typeof theme === "number" ? CARD_THEMES[theme % CARD_THEMES.length] : theme;
  const d = DIM[size];
  return (
    <div
      className="icard"
      onClick={onClick}
      style={{
        width: d.w,
        height: d.h,
        borderRadius: d.r,
        background: `linear-gradient(152deg, ${t.stops[0]} 0%, ${t.stops[1]} 55%, ${t.stops[2]} 100%)`,
        border: "1px solid rgba(255,255,255,0.18)",
        boxShadow: "var(--card-shadow)",
        color: t.ink,
        cursor: onClick ? "pointer" : undefined,
        ...style,
      }}
    >
      <Badge px={d.badge} r={d.pad - 3} />
      <div style={{ position: "absolute", inset: d.pad, display: "flex", flexDirection: "column", justifyContent: "space-between" }}>
        <div style={{ fontWeight: 700, fontSize: d.name, lineHeight: 1.2, marginRight: d.badge + 6, display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden" }}>{name}</div>
        <div>
          <div style={{ display: "flex" }}>
            {logos.slice(0, 4).map((l, i) => (
              <span key={l} style={{ marginLeft: i ? -d.logo / 3 : 0, position: "relative", zIndex: 4 - i }}>
                <Logo t={l} px={d.logo} ring="rgba(0,0,0,0.25)" />
              </span>
            ))}
            {logos.length > 4 && (
              <span style={{ marginLeft: -d.logo / 3, width: d.logo + 4, height: d.logo + 4, borderRadius: "50%", border: "2px solid rgba(0,0,0,0.25)", background: "#EEF2ED", color: "#0B0C0E", display: "inline-grid", placeItems: "center", fontSize: d.logo * 0.38, fontWeight: 700 }}>
                +{logos.length - 4}
              </span>
            )}
          </div>
          <div style={{ fontFamily: "var(--f-display)", fontWeight: 500, fontSize: d.num, lineHeight: 1.15, marginTop: d.pad * 0.45, letterSpacing: "-0.02em" }}>{big}</div>
          {sub && (
            <div className="mono" style={{ fontSize: Math.max(10, d.name * 0.72), opacity: 0.72, marginTop: 2 }}>
              {sub}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

const pct = (v: number) => `${v >= 0 ? "+" : "−"}${Math.abs(v).toFixed(2)}%`;

// ------------------------------------------------------------------ stock cards (kickoff's design)
// A black card with the stock's own colour glowing up from below, a huge ticker (solid, then outline),
// the logo as a tilted watermark, and a white price bar. Sizes: lg 218 × 312 · md 150 × 215 · sm 104 × 149.
const SC: Record<Size, { w: number; h: number; r: number; pad: number; badge: number; wm: [number, number, number] }> = {
  lg: { w: 218, h: 312, r: 22, pad: 15, badge: 30, wm: [170, -38, 118] },
  md: { w: 150, h: 215, r: 16, pad: 10, badge: 22, wm: [118, -28, 80] },
  sm: { w: 104, h: 149, r: 12, pad: 8, badge: 18, wm: [80, -20, 56] },
};
const tickerPx = (n: number, size: Size) =>
  size === "lg" ? (n >= 5 ? 50 : n === 4 ? 60 : 72) : size === "md" ? (n >= 5 ? 34 : n === 4 ? 41 : 50) : n >= 5 ? 23 : n === 4 ? 28 : 34;

function glow(c: string, l: string) {
  return [
    `radial-gradient(38% 22% at 28% 52%, ${c} 0%, transparent 100%)`,
    `radial-gradient(30% 34% at 66% 40%, ${c} 0%, transparent 100%)`,
    `radial-gradient(34% 16% at 64% 74%, ${l} 0%, transparent 100%)`,
    `radial-gradient(28% 14% at 30% 80%, ${l} 0%, transparent 100%)`,
    `linear-gradient(180deg, #000 0%, #000 20%, ${c} 48%, ${c} 60%, ${l} 82%, ${l} 100%)`,
  ].join(",");
}

const arrow = (v: number) => `${v >= 0 ? "▲" : "▼"} ${Math.abs(v).toFixed(2)}%`;

/** A stock token as a card: its ticker, name, logo, price and 24h change; optionally its weight in a basket.
 *  The + starts a basket with this stock (`plus` shows it on the medium card too). `plain`: no + at all,
 *  for cards on the landing page, which only show the product. */
export function StockCert({ t, size = "md", weight, style, onClick, plain, plus }: { t: string; size?: Size; weight?: number; style?: CSSProperties; onClick?: () => void; plain?: boolean; plus?: boolean }) {
  const show = useShowcase();
  const s = show ? SHOW_STOCKS[t] : STOCKS[t];
  if (!s) return null;
  const d = SC[size];
  const col = CARD_COLOR[t] ?? { c: "#4FAE12", l: "#EBF7E2" };
  const src = logoOf(t);
  const px = Math.min(tickerPx(t.length, size), fitTicker(t, size));
  const up = s.change24h >= 0;
  return (
    <div
      className={`scard scard-${size}`}
      onClick={onClick}
      style={{ width: d.w, height: d.h, borderRadius: d.r, cursor: onClick ? "pointer" : undefined, ["--c" as string]: col.c, ["--frame-r" as string]: `${Math.max(4, d.r - 7)}px`, ...style }}
      aria-label={`${s.name} (${t})`}
    >
      <div className="scard-glow" style={{ background: glow(col.c, col.l) }} />
      {src && size !== "sm" && <img className="scard-wm" src={src} alt="" aria-hidden style={{ width: d.wm[0], height: d.wm[0], right: d.wm[1], top: d.wm[2] }} />}
      <div className="scard-in" style={{ padding: d.pad }}>
        <div className="scard-top">
          <span className="scard-kind" style={{ fontSize: size === "lg" ? 9.5 : 8 }}>
            <Mark size={size === "lg" ? 18 : size === "md" ? 14 : 12} accent="#d2e39a" />
            {weight !== undefined && size !== "sm" && <span className="scard-w">{weight}%</span>}
          </span>
          <span className="scard-badge" style={{ width: d.badge, height: d.badge }}>
            {src && <img src={src} alt={t} />}
          </span>
        </div>
        <div className="scard-tk" style={{ fontSize: px, marginTop: size === "lg" ? 24 : size === "md" ? 16 : 12 }}>
          {t}
        </div>
        <div className="scard-tk scard-tk-o" style={{ fontSize: px }} aria-hidden>
          {t}
        </div>
        {size === "lg" && <div className="scard-name">{s.name}</div>}
        {size === "sm" ? (
          weight !== undefined && <div className="scard-bar scard-bar-sm">{weight}%</div>
        ) : (
          <div className={`scard-bar ${size === "lg" ? "" : "scard-bar-md"}`}>
            <div>
              <div className="scard-p">{usd(s.price)}</div>
              <div className={`scard-c ${up ? "u" : "d"}`}>{arrow(s.change24h)}</div>
            </div>
            {(size === "lg" || plus) && !plain && (
              <button
                className="scard-plus"
                aria-label={`Start a basket with ${s.name}`}
                title={`Start a basket with ${t}`}
                onClick={(e) => {
                  e.stopPropagation();
                  go(`/create/${t}`);
                }}
              >
                <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden>
                  <path d="M6 1v10M1 6h10" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
                </svg>
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

const NAMES_SHORT = (n: string) => n.replace(/\s*\(.*\)$/, "");

// Archivo Black's advance widths, in em, for fitting a ticker to the card. Wide letters, narrow ones
// and the small i differ a lot, so iGOOGL needs a smaller size than GOOGL to stay inside the frame.
const GLYPH: Record<string, number> = { i: 0.36, I: 0.4, J: 0.62, M: 0.98, W: 1.1, Q: 0.86, O: 0.86, G: 0.84, D: 0.82, C: 0.78, "1": 0.6 };
const emWidth = (s: string) => [...s].reduce((w, ch) => w + (GLYPH[ch] ?? 0.76) - 0.04, 0);

/** The largest ticker size (up to the stock card's) that fits inside the card's frame. */
function fitTicker(sym: string, size: Size) {
  const room = SC[size].w - SC[size].pad * 2 - (size === "sm" ? 2 : 6);
  return Math.min(tickerPx(sym.length - (sym.startsWith("i") ? 1 : 0), size), Math.floor(room / emWidth(sym)));
}

/** An iToken as a card: the stock card with its colours turned over. Where the stock card runs from
 *  black at the top through its colour to light, the iToken runs from paper through the same colour to
 *  dark, with ink type, a −1× tag and a paper price bar. Logo, watermark and layout stay where they are
 *  on the stock's card. `t` is the stock's ticker (NVDA for iNVDA). */
export function InverseCert({ t, size = "md", weight, style, onClick, plus }: { t: string; size?: Size; weight?: number; style?: CSSProperties; onClick?: () => void; plus?: boolean }) {
  useITokens();
  const show = useShowcase();
  const s = show ? SHOW_STOCKS[t] : STOCKS[t];
  const v = show ? showIToken(t) : iTokenOf(t);
  if (!s || !v) return null;
  const d = SC[size];
  const col = CARD_COLOR[t] ?? { c: "#4FAE12", l: "#EBF7E2" };
  const src = logoOf(t);
  const sym = v.symbol;
  const px = fitTicker(sym, size);
  const up = v.change24h >= 0;
  const priced = v.price > 0;
  return (
    <div
      className={`scard scard-inv scard-${size}`}
      onClick={onClick}
      style={{ width: d.w, height: d.h, borderRadius: d.r, cursor: onClick ? "pointer" : undefined, ["--c" as string]: col.c, ["--frame-r" as string]: `${Math.max(4, d.r - 7)}px`, ...style }}
      aria-label={`${sym}, inverse ${s.name}`}
    >
      <div className="scard-glow" style={{ background: glowInv(col.c) }} />
      {src && size !== "sm" && <img className="scard-wm" src={src} alt="" aria-hidden style={{ width: d.wm[0], height: d.wm[0], right: d.wm[1], top: d.wm[2] }} />}
      <div className="scard-in" style={{ padding: d.pad }}>
        <div className="scard-top">
          <span className="scard-kind" style={{ fontSize: size === "lg" ? 9.5 : 8 }}>
            <Mark size={size === "lg" ? 18 : size === "md" ? 14 : 12} accent="#123e2b" />
            <span className="scard-x">−1×</span>
            {weight !== undefined && size !== "sm" && <span className="scard-w">{weight}%</span>}
          </span>
          <span className="scard-badge" style={{ width: d.badge, height: d.badge }}>
            {src && <img src={src} alt={t} />}
          </span>
        </div>
        <div className="scard-tk" style={{ fontSize: px, marginTop: size === "lg" ? 24 : size === "md" ? 16 : 12 }}>
          {sym}
        </div>
        <div className="scard-tk scard-tk-o" style={{ fontSize: px }} aria-hidden>
          {sym}
        </div>
        {size === "lg" && <div className="scard-name">Inverse {NAMES_SHORT(s.name)}</div>}
        {size === "sm" ? (
          weight !== undefined && <div className="scard-bar scard-bar-sm">{weight}%</div>
        ) : (
          <div className={`scard-bar ${size === "lg" ? "" : "scard-bar-md"}`}>
            <div>
              <div className="scard-p">{priced ? usd(v.price, v.price < 10 ? 4 : 2) : "—"}</div>
              <div className={`scard-c ${up ? "u" : "d"}`}>{priced ? (v.priceSettling ? "Settling" : arrow(v.change24h)) : v.status === "loading" ? <Shimmer w={56} h="0.9em" /> : "Not live yet"}</div>
            </div>
            {(size === "lg" || plus) && (
              <button
                className="scard-plus"
                aria-label={`Mint ${sym}`}
                title={`Mint ${sym}`}
                onClick={(e) => {
                  e.stopPropagation();
                  go(`/stock/${sym}`);
                }}
              >
                <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden>
                  <path d="M6 1v10M1 6h10" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
                </svg>
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/** The stock card's glow with black and light swapped: paper at the top, the colour, then dark. */
function glowInv(c: string) {
  const dark = mix(c, "#0b0c0e", 0.62);
  return [
    `radial-gradient(38% 20% at 28% 66%, ${c} 0%, transparent 100%)`,
    `radial-gradient(30% 26% at 70% 58%, ${c} 0%, transparent 100%)`,
    `radial-gradient(34% 16% at 64% 88%, ${dark} 0%, transparent 100%)`,
    `linear-gradient(180deg, #f3efe4 0%, #f3efe4 36%, ${mix(c, "#f3efe4", 0.55)} 50%, ${c} 66%, ${c} 74%, ${dark} 100%)`,
  ].join(",");
}

/** Any token a basket can hold, as its card: a stock, or an iToken (iNVDA). */
export function TokenCert(p: { t: string; size?: Size; weight?: number; style?: CSSProperties; onClick?: () => void; plus?: boolean }) {
  return isIToken(p.t) ? <InverseCert {...p} t={p.t.slice(1)} /> : <StockCert {...p} />;
}

/** A stock's card with its iToken on the back. The flip button (or `flipped` from outside) turns it over;
 *  a click on either face opens that token's page. */
export function FlipCert({ t, size = "md", flipped, onFlip, plus, open = true }: { t: string; size?: Size; flipped?: boolean; onFlip?: (b: boolean) => void; plus?: boolean; open?: boolean }) {
  const [own, setOwn] = useState(false);
  const f = flipped ?? own;
  const d = SC[size];
  const set = (b: boolean) => (onFlip ? onFlip(b) : setOwn(b));
  const show = useShowcase();
  // no short market on Hyperliquid: no iToken to turn over to
  if (!(show ? !!SHOW_STOCKS[t] : hasIToken(t))) {
    return (
      <div className="flip" style={{ width: d.w }}>
        <StockCert t={t} size={size} plus={plus} onClick={open ? () => go(`/stock/${t}`) : undefined} />
        <span className="flip-btn flip-none" title={`Hyperliquid has no short market for ${t} yet, so it has no iToken`}>
          No iToken yet
        </span>
      </div>
    );
  }
  return (
    <div className={`flip${f ? " is-flipped" : ""}`} style={{ width: d.w }}>
      <div className="flip-in" style={{ width: d.w, height: d.h }}>
        <div className="flip-face" aria-hidden={f}>
          <StockCert t={t} size={size} plus={plus} onClick={open ? () => go(`/stock/${t}`) : () => set(true)} />
        </div>
        <div className="flip-face flip-back" aria-hidden={!f}>
          <InverseCert t={t} size={size} plus={plus} onClick={open ? () => go(`/stock/i${t}`) : () => set(false)} />
        </div>
      </div>
      <button className="flip-btn" onClick={() => set(!f)} aria-pressed={f} title={f ? `Show ${t}` : `Show i${t}, its inverse`}>
        <span className={f ? undefined : "on"}>{t}</span>
        <svg width="14" height="10" viewBox="0 0 14 10" aria-hidden>
          <path d="M1 3h11l-2.5-2.5M13 7H2l2.5 2.5" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        <span className={f ? "on" : undefined}>i{t}</span>
      </button>
    </div>
  );
}

/** A basket as a card: its name, the real logos inside, its 30-day return. */
export function BasketCert({ b, size = "md", style, onClick }: { b: Basket; size?: Exclude<Size, "sm">; style?: CSSProperties; onClick?: () => void }) {
  const month = (b.history[b.history.length - 1] / b.history[0] - 1) * 100;
  return <Card theme={basketThemeIndex(b)} size={size} name={b.name} logos={b.parts.map((p) => p.t)} big={pct(month)} sub={`${usd(b.price)} · 30d`} style={style} onClick={onClick} />;
}

// ------------------------------------------------------------------ outcome cards (HIP-4)
// One side of an outcome market as a card. Yes is the stock card (black, the asset's colour glowing
// up from below); No is that card turned over the way an iToken is (paper, then colour, then dark).
// The big figure is the market's chance for that side, in cents: what a share costs and what the
// market thinks it's worth. The bar carries the token's symbol and the settlement day.
const ASSET_COLOR: Record<string, string> = { BTC: "#F7931A", ETH: "#627EEA", HYPE: "#50D2C1", SOL: "#9945FF" };
const outcomeColour = (asset: string | null) => {
  const c = (asset && (CARD_COLOR[asset]?.c ?? ASSET_COLOR[asset] ?? BRAND_COLOR[asset])) || "#4FAE12";
  return { c, l: mix(c, "#ffffff", 0.82) };
};

export interface OutcomeCardSide {
  symbol: string;
  question: string;
  sideName: string;
  side: number;
  asset: string | null;
  settleTime: number;
  payout: number | null;
}

/** yBTC44.9K-23DEC -> ["yBTC44.9K", "23DEC"]: the solid line and the outline line under it. */
const splitSymbol = (sym: string): [string, string] => {
  const i = sym.lastIndexOf("-");
  return i > 0 ? [sym.slice(0, i), sym.slice(i + 1)] : [sym, sym];
};

/** One side of an outcome as a card, laid out like a stock's: the symbol big (solid, then outline),
 *  and in the bar the price in cents with its 24h move. Everything else is on its page.
 *  `chance`: 0 to 1 (the book's middle), null while unknown. `move`: dollars over 24h. */
export function OutcomeCert({ o, chance, move, size = "md", weight, style, onClick }: { o: OutcomeCardSide; chance: number | null | undefined; move?: number | null; size?: Size; weight?: number; style?: CSSProperties; onClick?: () => void }) {
  const d = SC[size];
  const no = o.side !== 0;
  const col = outcomeColour(o.asset);
  const src = o.asset ? logoOf(o.asset) : undefined;
  const [a, b] = splitSymbol(o.symbol);
  const px = Math.min(fitTicker(a, size), fitTicker(b, size));
  const tag = /^(yes|no)$/i.test(o.sideName) ? o.sideName.toUpperCase() : o.sideName.slice(0, 4).toUpperCase();
  const price = o.payout !== null ? usd(o.payout) : chance == null ? "—" : `${(chance * 100).toFixed(chance < 0.1 ? 1 : 0)}¢`;
  const mv =
    o.payout !== null ? "Settled" : move == null ? (chance === undefined ? <Shimmer w={44} h="0.9em" /> : "—") : `${move >= 0 ? "▲" : "▼"} ${Math.abs(move * 100).toFixed(1)}¢`;
  return (
    <div
      className={`scard scard-out${no ? " scard-inv" : ""} scard-${size}`}
      onClick={onClick}
      style={{ width: d.w, height: d.h, borderRadius: d.r, cursor: onClick ? "pointer" : undefined, ["--c" as string]: col.c, ["--frame-r" as string]: `${Math.max(4, d.r - 7)}px`, ...style }}
      aria-label={`${o.symbol}: ${o.question} ${o.sideName}`}
    >
      <div className="scard-glow" style={{ background: no ? glowInv(col.c) : glow(col.c, col.l) }} />
      {src && size !== "sm" && <img className="scard-wm" src={src} alt="" aria-hidden style={{ width: d.wm[0], height: d.wm[0], right: d.wm[1], top: d.wm[2] }} />}
      <div className="scard-in" style={{ padding: d.pad }}>
        <div className="scard-top">
          <span className="scard-kind" style={{ fontSize: size === "lg" ? 9.5 : 8 }}>
            <Mark size={size === "lg" ? 18 : size === "md" ? 14 : 12} accent={no ? "#123e2b" : "#d2e39a"} />
            <span className="scard-x">{tag}</span>
            {weight !== undefined && size !== "sm" && <span className="scard-w">{weight}%</span>}
          </span>
          <span className="scard-badge" style={{ width: d.badge, height: d.badge }}>
            {src ? <img src={src} alt={o.asset ?? ""} /> : <span className="scard-q">?</span>}
          </span>
        </div>
        <div className="scard-tk" style={{ fontSize: px, marginTop: size === "lg" ? 24 : size === "md" ? 16 : 12 }}>
          {a}
        </div>
        <div className="scard-tk scard-tk-o" style={{ fontSize: px }} aria-hidden={a === b}>
          {b}
        </div>
        {size === "sm" ? (
          <div className="scard-bar scard-bar-sm">{weight !== undefined ? `${weight}%` : price}</div>
        ) : (
          <div className={`scard-bar ${size === "lg" ? "" : "scard-bar-md"}`}>
            <div>
              <div className="scard-p">{price}</div>
              <div className={`scard-c ${move != null && move < 0 ? "d" : "u"}`}>{mv}</div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/** A market as one card: Yes on the front, No on the back. A click on a face opens that side's page. */
export function OutcomeFlip({ yes, no, chance, move = () => null, size = "md", flipped, onFlip, open = true }: { yes: OutcomeCardSide; no: OutcomeCardSide | null; chance: (o: OutcomeCardSide) => number | null | undefined; move?: (o: OutcomeCardSide) => number | null; size?: Size; flipped?: boolean; onFlip?: (b: boolean) => void; open?: boolean }) {
  const [own, setOwn] = useState(false);
  const f = flipped ?? own;
  const d = SC[size];
  const set = (b: boolean) => (onFlip ? onFlip(b) : setOwn(b));
  const page = (o: OutcomeCardSide) => go(`/outcome/${o.symbol}`);
  if (!no)
    return (
      <div className="flip" style={{ width: d.w }}>
        <OutcomeCert o={yes} chance={chance(yes)} move={move(yes)} size={size} onClick={open ? () => page(yes) : undefined} />
      </div>
    );
  return (
    <div className={`flip${f ? " is-flipped" : ""}`} style={{ width: d.w }}>
      <div className="flip-in" style={{ width: d.w, height: d.h }}>
        <div className="flip-face" aria-hidden={f}>
          <OutcomeCert o={yes} chance={chance(yes)} move={move(yes)} size={size} onClick={open ? () => page(yes) : () => set(true)} />
        </div>
        <div className="flip-face flip-back" aria-hidden={!f}>
          <OutcomeCert o={no} chance={chance(no)} move={move(no)} size={size} onClick={open ? () => page(no) : () => set(false)} />
        </div>
      </div>
      <button className="flip-btn" onClick={() => set(!f)} aria-pressed={f} title={f ? `Show ${yes.sideName}` : `Show ${no.sideName}`}>
        <span className={f ? undefined : "on"}>{yes.sideName}</span>
        <svg width="14" height="10" viewBox="0 0 14 10" aria-hidden>
          <path d="M1 3h11l-2.5-2.5M13 7H2l2.5 2.5" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        <span className={f ? "on" : undefined}>{no.sideName}</span>
      </button>
    </div>
  );
}
