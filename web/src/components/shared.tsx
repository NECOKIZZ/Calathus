import { SHOW_LEAGUE } from "../chains";
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { ArrowUpRight, Sun, Moon } from "lucide-react";
import { BASKETS, STOCKS, logoOf, usd, type Basket } from "../data";
import { showThemeIndex } from "../showcase";
import { BasketToken } from "./BasketToken";
import { NetworkSwitcher, WalletButton } from "./WalletUi";

// ------------------------------------------------------------------ routing (hash, so a static file works)
export function useRoute(): string[] {
  const read = () => (window.location.hash.replace(/^#/, "") || "/").split("/").filter(Boolean);
  const [r, setR] = useState(read);
  useEffect(() => {
    let page = read()[0];
    const on = () => {
      const next = read();
      setR(next);
      // a new page starts at the top; switching tabs within a page (Markets' Baskets, New, Activity…)
      // keeps the scroll where it was
      if (next[0] !== page) window.scrollTo({ top: 0 });
      page = next[0];
    };
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return r;
}

export const go = (path: string) => {
  window.location.hash = path;
};

// ------------------------------------------------------------------ reveal on scroll
export function Reveal({ children, delay = 0, style, className = "" }: { children: ReactNode; delay?: number; style?: CSSProperties; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(
      ([e]) => {
        if (e.isIntersecting) {
          el.classList.add("in");
          io.disconnect();
        }
      },
      { threshold: 0.15 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return (
    <div ref={ref} className={`reveal ${className}`} style={{ transitionDelay: `${delay}ms`, ...style }}>
      {children}
    </div>
  );
}

// ------------------------------------------------------------------ brand
/** The Calathus mark: one bowl, a half disc cut into three bands. The rim is the accent
 *  (lime on night, forest on paper; pass accent on cards, which stay dark in both themes);
 *  the body takes the text colour. Approved 19 Dec 2026. */
export function Mark({ size = 28, accent = "var(--accent)" }: { size?: number; accent?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 100 100" aria-hidden style={{ flex: "none" }}>
      <path fill={accent} d="M8,29 L92,29 A42,42 0 0 1 90.552,39.933 L9.448,39.933 A42,42 0 0 1 8,29 Z" />
      <path fill="currentColor" d="M10.978,44.533 L89.022,44.533 A42,42 0 0 1 82.612,55.467 L17.388,55.467 A42,42 0 0 1 10.978,44.533 Z" />
      <path fill="currentColor" d="M21.736,60.067 L78.264,60.067 A42,42 0 0 1 21.736,60.067 Z" />
    </svg>
  );
}

export function Logo() {
  return (
    <a href="#/" style={{ display: "inline-flex", alignItems: "center", gap: 10, color: "var(--text)" }} aria-label="Calathus home">
      <Mark size={28} />
      <span className="logo-word" style={{ fontFamily: "var(--f-display)", fontSize: 27, letterSpacing: "-0.025em", lineHeight: 1 }}>Calathus</span>
    </a>
  );
}

// ------------------------------------------------------------------ nav + ticker tape
// Few tabs, the fewer the better: stocks, iTokens and seeding are tabs on Markets, and every stock has
// its own page. Room is left here for new primitives as they ship.
export const LINKS = [
  { href: "#/markets", label: "Markets", key: "markets" },
  { href: "#/league", label: "League", key: "league" },
  { href: "#/portfolio", label: "Portfolio", key: "portfolio" },
  { href: "#/learn", label: "Docs", key: "learn" },
].filter((l) => SHOW_LEAGUE || l.key !== "league");
/** Pages that sit under Markets light up its tab. */
export const MARKET_ROUTES = ["markets", "basket", "stock", "stocks", "itokens", "seeding", "seed", "create", "activity", "outcome"];

/** Light or dark: follows the device until the visitor picks one (remembered on this browser). */
function useTheme(): ["light" | "dark", () => void] {
  const sys = () => (window.matchMedia?.("(prefers-color-scheme: light)").matches ? "light" : "dark");
  const [theme, setTheme] = useState<"light" | "dark">(() => {
    try {
      const saved = localStorage.getItem("calathus-theme");
      if (saved === "light" || saved === "dark") {
        document.documentElement.dataset.theme = saved;
        return saved;
      }
    } catch {
      /* storage blocked */
    }
    return sys();
  });
  const toggle = () => {
    const next = theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    try {
      localStorage.setItem("calathus-theme", next);
    } catch {
      /* storage blocked */
    }
    setTheme(next);
  };
  return [theme, toggle];
}

export function Nav({ route }: { route: string[] }) {
  const [theme, toggle] = useTheme();
  return (
    <header className="nav">
      {/* the bar lines up with the page content, not the edges of the screen */}
      <div className="nav-in">
        <Logo />
        <nav className="nav-links" aria-label="Main">
          {LINKS.map((l) => (
            <a key={l.key} href={l.href} className={route[0] === l.key || (l.key === "markets" && MARKET_ROUTES.includes(route[0])) ? "active" : undefined}>
              {l.label}
            </a>
          ))}
        </nav>
        <div className="nav-right">
          <button className="icon-btn" onClick={toggle} aria-label={theme === "dark" ? "Light mode" : "Dark mode"} title={theme === "dark" ? "Light mode" : "Dark mode"}>
            {theme === "dark" ? <Sun size={16} /> : <Moon size={16} />}
          </button>
          {route.length === 0 ? (
            // the landing page sells the product; the network and the wallet belong to the app
            <a href="#/markets" className="btn btn-white btn-sm">
              Launch app
            </a>
          ) : (
            <>
              <NetworkSwitcher />
              <WalletButton />
            </>
          )}
        </div>
      </div>
    </header>
  );
}

/** The landing page's bar: the name in the middle, a way to read on at the left and Launch app at the right.
    The app's own links, the network, the wallet and the light/dark switch live inside the app. */
export function LandingNav() {
  const [theme, toggle] = useTheme();
  const themeBtn = (cls: string) => (
    <button className={`icon-btn ${cls}`} onClick={toggle} aria-label={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}>
      {theme === "dark" ? <Sun size={16} /> : <Moon size={16} />}
    </button>
  );
  const toHow = (e: React.MouseEvent) => {
    // the app routes on the hash, so scroll instead of changing it
    e.preventDefault();
    document.getElementById("how")?.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  return (
    <header className="nav nav-landing">
      <div className="nav-in">
        <nav className="nav-side" aria-label="Site">
          <a href="#how" onClick={toHow} className="hide-sm">
            How it works
          </a>
          <a href="#/learn">Docs</a>
          {/* on phones the switch sits on the left, so both sides stay the same width and the logo stays centred */}
          {themeBtn("theme-sm")}
        </nav>
        <Logo />
        <div className="nav-side nav-side-r">
          {themeBtn("theme-lg")}
          <a href="#/markets" className="btn btn-white btn-sm">
            Launch app
          </a>
        </div>
      </div>
    </header>
  );
}

export function Tape() {
  const items = Object.values(STOCKS);
  const row = (k: string) =>
    items.map((s) => (
      <a key={k + s.ticker} href={`#/stock/${s.ticker}`} style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: 13 }}>
                <span style={{ fontWeight: 600 }}>{s.ticker}</span>
        <span className="num muted">{usd(s.price)}</span>
        <Change v={s.change24h} />
      </a>
    ));
  return (
    <div className="tape" aria-label="Stock prices">
      <div className="tape-track">
        {row("a")}
        {row("b")}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ footer
const COLS: { title: string; links: [string, string][] }[] = [
  { title: "Product", links: [["Markets", "#/markets"], ["Stocks and iTokens", "#/markets/stocks"], ...(SHOW_LEAGUE ? [["League", "#/league"] as [string, string]] : []), ["Create a basket", "#/create"]] },
  { title: "Chains", links: [["Elysium", "#/markets"]] },
  { title: "Developers", links: [["Docs", "#/learn"], ["Contracts", "#/"], ["GitHub", "#/"]] },
  { title: "Company", links: [["About", "#/"], ["Careers", "#/"], ["Contact", "#/"]] },
  { title: "Legal", links: [["Terms", "#/"], ["Privacy", "#/"], ["Risk disclosure", "#/"]] },
];

export function Footer() {
  return (
    <footer className="footer">
      <div className="wrap">
        <div style={{ display: "grid", gridTemplateColumns: "1.5fr repeat(5, 1fr)", gap: 32 }} className="stack-sm">
          <div>
            <Logo />
            <p className="muted" style={{ fontSize: 15, margin: "24px 0", lineHeight: 1.45, maxWidth: 260 }}>
              Tokenized stock baskets. Every basket holds the stocks it says it holds, and redeems for them.
            </p>
            <a className="btn-text" href="#/" style={{ height: "auto", fontSize: 15 }}>
              @Calathus on X
            </a>
          </div>
          {COLS.map((c) => (
            <div key={c.title}>
              <h4>{c.title}</h4>
              <ul>
                {c.links.map(([l, h]) => (
                  <li key={l}>
                    <a href={h}>{l}</a>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
        <hr className="divider" style={{ margin: "72px 0 24px" }} />
        <div style={{ display: "flex", justifyContent: "space-between", gap: 24, flexWrap: "wrap", fontSize: 14 }}>
          <span className="muted">Calathus · baskets of tokenized stocks · redeem in kind</span>
          <span className="muted">© 2026 Calathus</span>
        </div>
        <p className="dim" style={{ fontSize: 12, maxWidth: 760, margin: "16px 0 0", lineHeight: 1.6 }}>
          Baskets hold tokenized stocks issued by third parties. A basket is not a regulated fund. Not available to US persons. Capital is at risk.
        </p>
      </div>
    </footer>
  );
}

// ------------------------------------------------------------------ data cells
/** A stock's logo. An iToken (`inverse`, or a ticker like iTSLA) gets the same logo in a ring with a white, dark-edged −1× tag at its top-right corner. */
export function StockLogo({ t, size = 28, inverse }: { t: string; size?: number; inverse?: boolean }) {
  const inv = inverse ?? /^i(?=[A-Z])/.test(t);
  const src = logoOf(t.replace(/^i(?=[A-Z])/, ""));
  const face = (
    <span
      className={inv ? "logo-inv" : undefined}
      style={{ width: size, height: size, borderRadius: "50%", overflow: "hidden", background: "#fff", flex: "none", boxShadow: inv ? undefined : "0 0 0 2px var(--bg)", display: "inline-block" }}
    >
      {src && <img src={src} alt={t} width={size} height={size} />}
    </span>
  );
  if (!inv) return face;
  return (
    <span className="logo-i" style={{ width: size, height: size }}>
      {face}
      <span className="logo-i-tag" style={{ fontSize: Math.max(6.5, Math.round(size * 0.22 * 2) / 2) }}>
        −1×
      </span>
    </span>
  );
}

/** The logos of what a basket holds. With `link`, each one opens its stock's page. */
export function Logos({ basket, size = 26, max = 4, link = false }: { basket: Basket; size?: number; max?: number; link?: boolean }) {
  return (
    <span style={{ display: "inline-flex", alignItems: "center" }}>
      {basket.parts.slice(0, max).map((p, i) =>
        link ? (
          <a
            key={p.t}
            href={`#/stock/${p.t}`}
            title={p.t}
            onClick={(e) => e.stopPropagation()}
            style={{ marginLeft: i ? -size * 0.3 : 0, position: "relative", zIndex: max - i, display: "inline-flex" }}
          >
            <StockLogo t={p.t} size={size} />
          </a>
        ) : (
          <span key={p.t} style={{ marginLeft: i ? -size * 0.3 : 0, position: "relative", zIndex: max - i, display: "inline-flex" }}>
            <StockLogo t={p.t} size={size} />
          </span>
        ),
      )}
      {basket.parts.length > max && (
        <span className="mono dim" style={{ fontSize: 12, marginLeft: 6 }}>
          +{basket.parts.length - max}
        </span>
      )}
    </span>
  );
}

/** A basket's mark: one token, ringed by what it holds (BasketToken). Same colours as its card. */
export function BasketMark({ basket, size = 36 }: { basket: Basket; size?: number }) {
  const i = BASKETS.indexOf(basket);
  return <BasketToken symbol={basket.symbol} parts={basket.parts} theme={i >= 0 ? i : showThemeIndex(basket)} size={size} />;
}

/** A dollar gain or loss: green when up, red when down, plain at zero. */
export function Pnl({ x, digits = 2 }: { x: number; digits?: number }) {
  const z = Math.abs(x) < 0.005;
  const txt = `${z ? "" : x > 0 ? "+" : "−"}$${Math.abs(x).toFixed(digits)}`;
  return <span className={z ? "num" : x > 0 ? "up num" : "down num"}>{txt}</span>;
}

/** A shimmering placeholder where a value is still loading. */
export function Shimmer({ w = 64, h = "1em", style }: { w?: number | string; h?: number | string; style?: CSSProperties }) {
  return <span className="shimmer" aria-busy="true" aria-label="Loading" style={{ width: w, height: h, ...style }} />;
}

export function Change({ v, digits = 2 }: { v: number; digits?: number }) {
  return <span className={v >= 0 ? "up num" : "down num"}>{`${v >= 0 ? "+" : "−"}${Math.abs(v).toFixed(digits)}%`}</span>;
}

export function Line({ data, w = 120, h = 36, color, stroke = 1.6, dash }: { data: number[]; w?: number; h?: number; color?: string; stroke?: number; dash?: string }) {
  const min = Math.min(...data);
  const max = Math.max(...data);
  const pts = data.map((v, i) => `${((i / (data.length - 1)) * w).toFixed(1)},${(h - ((v - min) / (max - min || 1)) * (h - 4) - 2).toFixed(1)}`);
  const up = data[data.length - 1] >= data[0];
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} style={{ display: "block" }} aria-hidden>
      <polyline points={pts.join(" ")} fill="none" stroke={color ?? (up ? "var(--accent)" : "var(--down)")} strokeWidth={stroke} strokeDasharray={dash} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

export function SectionHead({ eyebrow, title, link }: { eyebrow?: string; title: ReactNode; link?: { href: string; label: string } }) {
  return (
    <div style={{ display: "flex", alignItems: "end", justifyContent: "space-between", marginBottom: 36, gap: 24 }}>
      <div>
        {eyebrow && <div className="eyebrow" style={{ marginBottom: 16 }}>{eyebrow}</div>}
        <h2 className="display h3">{title}</h2>
      </div>
      {link && (
        <a className="link-row" href={link.href}>
          {link.label} <ArrowUpRight size={16} />
        </a>
      )}
    </div>
  );
}

export function Stat({ label, value, sub, size = 40 }: { label: string; value: ReactNode; sub?: ReactNode; size?: number }) {
  return (
    <div className="ruled">
      <div className="muted" style={{ fontSize: 14 }}>
        {label}
      </div>
      <div className="figure" style={{ fontSize: size, marginTop: 10 }}>
        {value}
      </div>
      {sub && (
        <div className="muted" style={{ fontSize: 14, marginTop: 8 }}>
          {sub}
        </div>
      )}
    </div>
  );
}

/** An outcome token's logo: its asset's (BTC for a BTC price market), with its side as a tag: Y, N, or a
 *  team's first letters. Paper tag for No, ink for Yes, as on its card. */
export function OutcomeLogo({ asset, side, sideName, size = 28 }: { asset: string | null; side: number; sideName: string; size?: number }) {
  const src = asset ? logoOf(asset) : undefined;
  const tag = /^(yes|no)$/i.test(sideName) ? sideName[0].toUpperCase() : sideName.slice(0, 3).toUpperCase();
  return (
    <span className="logo-i" style={{ width: size, height: size }}>
      <span style={{ width: size, height: size, borderRadius: "50%", overflow: "hidden", background: "#fff", flex: "none", display: "inline-grid", placeItems: "center", boxShadow: "0 0 0 2px var(--bg)" }}>
        {src ? <img src={src} alt={asset ?? ""} width={size} height={size} /> : <span style={{ fontSize: size * 0.42, fontWeight: 700, color: "#0b0c0e" }}>?</span>}
      </span>
      <span className={`logo-o-tag${side !== 0 ? " no" : ""}`} style={{ fontSize: Math.max(7, Math.round(size * 0.24)) }}>
        {tag}
      </span>
    </span>
  );
}
