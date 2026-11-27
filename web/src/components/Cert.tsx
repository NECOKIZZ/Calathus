// Cards, built the way IndX builds its ETF cards: a diagonal three-stop gradient from one of five
// themes, a hairline white border, a deep shadow, the mark in a small dark square top-right, the name
// at the top, real logos and the number at the bottom. Stocks use the same card with their own logo.
import type { CSSProperties } from "react";
import { BASKETS, STOCKS, logoOf, usd, type Basket } from "../data";
import { Mark } from "./shared";
import { BRAND_COLOR } from "../brandColors";

/** IndX's card themes: gradient stops and the ink that reads on them. */
export const CARD_THEMES = [
  { stops: ["#C5DAC5", "#5E8C78", "#293234"], ink: "#0B0C0E" },
  { stops: ["#C9A6E0", "#6E5A9E", "#241F33"], ink: "#F6F8F5" },
  { stops: ["#E3B98F", "#A0643F", "#3A2418"], ink: "#0B0C0E" },
  { stops: ["#8FB3D9", "#3F6390", "#17243A"], ink: "#F6F8F5" },
  { stops: ["#9FD3C7", "#3E8A7B", "#142A26"], ink: "#0B0C0E" },
] as const;

export const basketThemeIndex = (b: Basket) => BASKETS.indexOf(b) % CARD_THEMES.length;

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
      <Mark size={px * 0.62} />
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

/** A stock token as a card: its name, its logo, its price and 24h change. */
export function StockCert({ t, size = "md", weight, style, onClick }: { t: string; size?: Size; weight?: number; style?: CSSProperties; onClick?: () => void }) {
  const s = STOCKS[t];
  if (!s) return null;
  return (
    <Card
      theme={brandTheme(t)}
      size={size}
      name={size === "sm" ? t : s.name}
      logos={[t]}
      big={size === "sm" ? (weight !== undefined ? `${weight}%` : t) : usd(s.price)}
      sub={size === "sm" ? undefined : `${t} · ${pct(s.change24h)}${weight !== undefined ? ` · ${weight}%` : ""}`}
      style={style}
      onClick={onClick}
    />
  );
}

/** A basket as a card: its name, the real logos inside, its 30-day return. */
export function BasketCert({ b, size = "md", style, onClick }: { b: Basket; size?: Exclude<Size, "sm">; style?: CSSProperties; onClick?: () => void }) {
  const month = (b.history[b.history.length - 1] / b.history[0] - 1) * 100;
  return <Card theme={basketThemeIndex(b)} size={size} name={b.name} logos={b.parts.map((p) => p.t)} big={pct(month)} sub={`${usd(b.price)} · 30d`} style={style} onClick={onClick} />;
}
