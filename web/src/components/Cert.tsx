// Stock certificates: every stock (and every basket) is a card, set like an old share certificate:
// an inset frame with corner ticks, a mono serial number, the ticker huge, the company in serif italic,
// a price line at the foot. Flat card stock in the four brand colours with a fine print grain.
import type { CSSProperties, ReactNode } from "react";
import { BASKETS, STOCKS, logoOf, usd, type Basket } from "../data";

export type Theme = "forest" | "lime" | "paper" | "ink";

const THEMES: Record<Theme, { bg: string; ink: string; text: string; sub: string; rule: string; up: string; down: string; border?: string }> = {
  forest: { bg: "#123e2b", ink: "#d2e39a", text: "#ffffff", sub: "rgba(255,255,255,0.62)", rule: "rgba(210,227,154,0.35)", up: "#d2e39a", down: "rgba(255,255,255,0.6)" },
  lime: { bg: "#d2e39a", ink: "#000000", text: "#000000", sub: "rgba(0,0,0,0.6)", rule: "rgba(0,0,0,0.3)", up: "#123e2b", down: "rgba(0,0,0,0.5)" },
  paper: { bg: "#ffffff", ink: "#000000", text: "#000000", sub: "rgba(0,0,0,0.55)", rule: "rgba(18,62,43,0.35)", up: "#123e2b", down: "rgba(0,0,0,0.5)" },
  ink: { bg: "#000000", ink: "#ffffff", text: "#ffffff", sub: "rgba(255,255,255,0.55)", rule: "rgba(255,255,255,0.25)", up: "#d2e39a", down: "rgba(255,255,255,0.55)", border: "rgba(255,255,255,0.18)" },
};

const ORDER: Theme[] = ["forest", "paper", "lime", "ink"];
const TICKERS = Object.keys(STOCKS).sort();
export const serialOf = (t: string) => TICKERS.indexOf(t) + 1;
export const themeOf = (t: string): Theme => ORDER[(serialOf(t) * 7) % ORDER.length];

type Size = "lg" | "md" | "sm";
const DIM: Record<Size, { w: number; h: number; r: number; inset: number; pad: number }> = {
  lg: { w: 252, h: 352, r: 18, inset: 12, pad: 16 },
  md: { w: 180, h: 252, r: 14, inset: 9, pad: 12 },
  sm: { w: 96, h: 128, r: 10, inset: 6, pad: 8 },
};

/** Ticker size that fills the card's inner width: wide letters (M, W) count for more. */
function tickerSize(t: string, size: Size) {
  const d = DIM[size];
  const inner = d.w - 2 * (d.inset + d.pad) - 2;
  const units = [...t].reduce((s, c) => s + (/[MW]/.test(c) ? 0.92 : /[I1]/.test(c) ? 0.36 : 0.72), 0);
  const cap = size === "lg" ? 92 : size === "md" ? 64 : 26;
  return Math.min(cap, Math.floor(inner / units));
}

function Badge({ t, px }: { t: string; px: number }) {
  const src = logoOf(t);
  return (
    <span style={{ width: px, height: px, borderRadius: "50%", background: "#fff", overflow: "hidden", display: "inline-grid", placeItems: "center", boxShadow: "0 0 0 2px rgba(0,0,0,0.08)", flex: "none" }}>
      {src && <img src={src} alt="" width={px} height={px} />}
    </span>
  );
}

function Shell({ theme, size, children, style, onClick }: { theme: Theme; size: Size; children: ReactNode; style?: CSSProperties; onClick?: () => void }) {
  const th = THEMES[theme];
  const d = DIM[size];
  return (
    <div
      className="cert"
      onClick={onClick}
      style={{ width: d.w, height: d.h, borderRadius: d.r, background: th.bg, color: th.text, border: th.border ? `1px solid ${th.border}` : undefined, cursor: onClick ? "pointer" : undefined, ...style }}
    >
      <span className="cert-frame" style={{ inset: d.inset, color: th.ink, borderRadius: Math.max(3, d.r - d.inset) }} />
      {children}
    </div>
  );
}

export function StockCert({ t, size = "md", weight, theme, style, onClick }: { t: string; size?: Size; weight?: number; theme?: Theme; style?: CSSProperties; onClick?: () => void }) {
  const s = STOCKS[t];
  if (!s) return null;
  const th = THEMES[theme ?? themeOf(t)];
  const d = DIM[size];
  const up = s.change24h >= 0;
  const p = d.inset + d.pad;

  if (size === "sm") {
    return (
      <Shell theme={theme ?? themeOf(t)} size="sm" style={style} onClick={onClick}>
        <div style={{ position: "absolute", inset: p - 2, display: "flex", flexDirection: "column", justifyContent: "space-between", alignItems: "flex-start", zIndex: 4 }}>
          <Badge t={t} px={22} />
          <div>
            <div className="display" style={{ fontSize: tickerSize(t, "sm"), fontWeight: 700, color: th.ink, letterSpacing: "-0.03em", lineHeight: 0.9 }}>
              {t}
            </div>
            {weight !== undefined && (
              <div className="mono" style={{ fontSize: 10, color: th.sub, marginTop: 4 }}>
                {weight}%
              </div>
            )}
          </div>
        </div>
      </Shell>
    );
  }

  const logo = logoOf(t);
  return (
    <Shell theme={theme ?? themeOf(t)} size={size} style={style} onClick={onClick}>
      {logo && (
        <img
          src={logo}
          alt=""
          aria-hidden
          style={{ position: "absolute", width: d.w * 0.78, height: d.w * 0.78, right: -d.w * 0.2, top: d.h * 0.16, opacity: 0.07, filter: "grayscale(1) contrast(1.2)", borderRadius: "50%", zIndex: 1, mixBlendMode: theme === "paper" || themeOf(t) === "paper" || themeOf(t) === "lime" ? "multiply" : "screen" }}
        />
      )}
      <div style={{ position: "absolute", inset: p, display: "flex", flexDirection: "column", zIndex: 4 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <span className="mono" style={{ fontSize: size === "lg" ? 11 : 9.5, letterSpacing: "0.12em", color: th.sub }}>
            № {String(serialOf(t)).padStart(3, "0")}
          </span>
          <Badge t={t} px={size === "lg" ? 34 : 26} />
        </div>
        <div style={{ marginTop: "auto" }}>
          <div className="mono" style={{ fontSize: size === "lg" ? 10.5 : 9, letterSpacing: "0.16em", color: th.sub, textTransform: "uppercase" }}>
            {s.kind === "etf" ? "Fund" : "Stock"} · token
            {weight !== undefined && <span style={{ color: th.ink }}> · {weight}%</span>}
          </div>
          <div className="display" style={{ fontSize: tickerSize(t, size), fontWeight: 700, color: th.ink, letterSpacing: "-0.04em", lineHeight: 0.86, marginTop: 6 }}>
            {t}
          </div>
          <div className="serif" style={{ fontSize: size === "lg" ? 21 : 16, color: th.text, marginTop: 6, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
            {s.name}
          </div>
        </div>
        <div style={{ borderTop: `1px solid ${th.rule}`, marginTop: size === "lg" ? 16 : 10, paddingTop: size === "lg" ? 12 : 8, display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
          <span className="num" style={{ fontSize: size === "lg" ? 17 : 13, fontWeight: 600 }}>
            {usd(s.price)}
          </span>
          <span className="num" style={{ fontSize: size === "lg" ? 12 : 10.5, color: up ? th.up : th.down, fontWeight: 600 }}>
            {up ? "▲" : "▼"} {Math.abs(s.change24h).toFixed(2)}%
          </span>
        </div>
      </div>
    </Shell>
  );
}

const BASKET_THEME: Record<string, Theme> = { "ai-kings": "forest", "core-four": "paper", "big-tech": "ink", "chip-stack": "lime", frontier: "forest", steady: "paper" };
export const basketTheme = (b: Basket): Theme => BASKET_THEME[b.id] ?? "forest";

export function BasketCert({ b, size = "md", theme, style, onClick }: { b: Basket; size?: Exclude<Size, "sm">; theme?: Theme; style?: CSSProperties; onClick?: () => void }) {
  const tk = theme ?? basketTheme(b);
  const th = THEMES[tk];
  const d = DIM[size];
  const p = d.inset + d.pad;
  const up = b.change24h >= 0;
  const idx = BASKETS.indexOf(b) + 1;
  return (
    <Shell theme={tk} size={size} style={style} onClick={onClick}>
      <div style={{ position: "absolute", inset: p, display: "flex", flexDirection: "column", zIndex: 4 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <span className="mono" style={{ fontSize: size === "lg" ? 11 : 9.5, letterSpacing: "0.12em", color: th.sub }}>
            BASKET № {String(idx).padStart(2, "0")}
          </span>
          <span className="mono" style={{ fontSize: size === "lg" ? 11 : 9.5, letterSpacing: "0.12em", color: th.ink }}>
            ${b.symbol}
          </span>
        </div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: size === "lg" ? 26 : 16 }}>
          {b.parts.map((x) => (
            <Badge key={x.t} t={x.t} px={size === "lg" ? 30 : 22} />
          ))}
        </div>
        <div style={{ marginTop: "auto" }}>
          <div className="display" style={{ fontSize: size === "lg" ? 44 : 31, fontWeight: 700, color: th.ink, letterSpacing: "-0.035em", lineHeight: 0.92 }}>
            {b.name}
          </div>
          <div className="serif" style={{ fontSize: size === "lg" ? 20 : 15, color: th.sub, marginTop: 6 }}>
            by {b.creator}
          </div>
        </div>
        <div style={{ borderTop: `1px solid ${th.rule}`, marginTop: size === "lg" ? 16 : 10, paddingTop: size === "lg" ? 12 : 8, display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
          <span className="num" style={{ fontSize: size === "lg" ? 17 : 13, fontWeight: 600 }}>
            {usd(b.price)}
          </span>
          <span className="num" style={{ fontSize: size === "lg" ? 12 : 10.5, color: up ? th.up : th.down, fontWeight: 600 }}>
            {up ? "▲" : "▼"} {Math.abs(b.change24h).toFixed(2)}%
          </span>
        </div>
      </div>
    </Shell>
  );
}
