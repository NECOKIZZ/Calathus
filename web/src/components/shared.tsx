import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { ChevronDown, Globe, Search, ArrowUpRight, Sun, Moon } from "lucide-react";
import { STOCKS, logoOf, usd, type Basket } from "../data";

// ------------------------------------------------------------------ routing (hash, so a static file works)
export function useRoute(): string[] {
  const read = () => (window.location.hash.replace(/^#/, "") || "/").split("/").filter(Boolean);
  const [r, setR] = useState(read);
  useEffect(() => {
    const on = () => {
      setR(read());
      window.scrollTo({ top: 0 });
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
export function Mark({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth={1.7} aria-hidden>
      <circle cx="16" cy="16" r="14.6" />
      <ellipse cx="16" cy="10.2" rx="8.2" ry="2" />
      <path d="M7.8 10.2 L11.2 23.2 Q16 25 20.8 23.2 L24.2 10.2" strokeLinejoin="round" />
      <path d="M9 14.6 Q16 16.6 23 14.6 M10.1 18.9 Q16 20.7 21.9 18.9" />
    </svg>
  );
}

export function Logo() {
  return (
    <a href="#/" style={{ display: "inline-flex", alignItems: "center", gap: 10, color: "var(--text)" }} aria-label="Calathus home">
      <Mark size={28} />
      <span style={{ fontFamily: "var(--f-display)", fontWeight: 600, fontSize: 20, letterSpacing: "-0.01em" }}>Calathus</span>
    </a>
  );
}

// ------------------------------------------------------------------ nav + ticker tape
const LINKS = [
  { href: "#/markets", label: "Markets", key: "markets" },
  { href: "#/stocks", label: "Stocks", key: "stocks" },
  { href: "#/league", label: "League", key: "league" },
  { href: "#/create", label: "Create", key: "create" },
  { href: "#/learn", label: "Learn", key: "learn", menu: true },
];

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
      <Logo />
      <nav className="nav-links" aria-label="Main">
        {LINKS.map((l) => (
          <a key={l.key} href={l.href} className={route[0] === l.key || (l.key === "stocks" && route[0] === "stock") || (l.key === "markets" && route[0] === "basket") ? "active" : undefined}>
            {l.label}
            {l.menu && <ChevronDown size={14} />}
          </a>
        ))}
      </nav>
      <div className="nav-right">
        <label className="search">
          <Search size={15} />
          <input placeholder="Search" aria-label="Search" />
          <span className="kbd">/</span>
        </label>
        <button className="icon-btn" onClick={toggle} aria-label={theme === "dark" ? "Light mode" : "Dark mode"} title={theme === "dark" ? "Light mode" : "Dark mode"}>
          {theme === "dark" ? <Sun size={16} /> : <Moon size={16} />}
        </button>
        <a href="#/markets" className="hide-sm" style={{ fontSize: 15, fontWeight: 500 }}>
          Log in
        </a>
        <a href="#/markets" className="btn btn-lime btn-sm">
          Connect wallet
        </a>
      </div>
    </header>
  );
}

export function Tape() {
  const items = Object.values(STOCKS);
  const row = (k: string) =>
    items.map((s) => (
      <a key={k + s.ticker} href={`#/stock/${s.ticker}`} style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: 13 }}>
        <StockLogo t={s.ticker} size={18} />
        <span className="mono" style={{ fontWeight: 600 }}>
          {s.ticker}
        </span>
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
  { title: "Product", links: [["Markets", "#/markets"], ["Stocks", "#/stocks"], ["League", "#/league"], ["Create a basket", "#/create"]] },
  { title: "Chains", links: [["Robinhood Chain", "#/"], ["Base", "#/"], ["Elysium", "#/"]] },
  { title: "Developers", links: [["Docs", "#/learn"], ["Contracts", "#/"], ["GitHub", "#/"]] },
  { title: "Company", links: [["About", "#/"], ["Careers", "#/"], ["Contact", "#/"]] },
  { title: "Legal", links: [["Terms", "#/"], ["Privacy", "#/"], ["Risk disclosure", "#/"]] },
];

export function Footer() {
  return (
    <footer className="footer">
      <div className="wrap">
        <div style={{ display: "grid", gridTemplateColumns: "1.4fr repeat(5, 1fr)", gap: 32 }} className="stack-sm">
          <div>
            <Logo />
            <p className="serif" style={{ fontSize: 22, margin: "18px 0 24px", color: "var(--text-2)", lineHeight: 1.2 }}>
              The market, by the basket.
            </p>
            <button className="btn btn-line btn-sm" style={{ gap: 8, fontWeight: 500 }}>
              <Globe size={15} /> English / USD
            </button>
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
        <hr className="divider" style={{ margin: "56px 0 24px" }} />
        <div style={{ display: "flex", justifyContent: "space-between", gap: 24, flexWrap: "wrap" }}>
          <p className="dim" style={{ fontSize: 12, maxWidth: 760, margin: 0, lineHeight: 1.6 }}>
            Baskets hold tokenized stocks issued by third parties. A basket is not a regulated fund. Not available to US persons. Capital is at risk.
          </p>
          <span className="mono dim" style={{ fontSize: 12 }}>
            © 2026 Calathus
          </span>
        </div>
      </div>
    </footer>
  );
}

// ------------------------------------------------------------------ data cells
export function StockLogo({ t, size = 28 }: { t: string; size?: number }) {
  const src = logoOf(t);
  return (
    <span style={{ width: size, height: size, borderRadius: "50%", overflow: "hidden", background: "#fff", flex: "none", boxShadow: "0 0 0 2px var(--bg)", display: "inline-block" }}>
      {src && <img src={src} alt={t} width={size} height={size} />}
    </span>
  );
}

export function Logos({ basket, size = 26, max = 4 }: { basket: Basket; size?: number; max?: number }) {
  return (
    <span style={{ display: "inline-flex", alignItems: "center" }}>
      {basket.parts.slice(0, max).map((p, i) => (
        <span key={p.t} style={{ marginLeft: i ? -size * 0.3 : 0, position: "relative", zIndex: max - i, display: "inline-flex" }}>
          <StockLogo t={p.t} size={size} />
        </span>
      ))}
      {basket.parts.length > max && (
        <span className="mono dim" style={{ fontSize: 12, marginLeft: 6 }}>
          +{basket.parts.length - max}
        </span>
      )}
    </span>
  );
}

/** A basket's mark: the real logos of what's inside, in a 2 × 2 tile. */
export function BasketMark({ basket, size = 36 }: { basket: Basket; size?: number }) {
  const cell = (size - 2) / 2;
  return (
    <span style={{ width: size, height: size, borderRadius: size * 0.28, overflow: "hidden", display: "inline-grid", gridTemplateColumns: "1fr 1fr", gap: 2, background: "var(--line)", flex: "none" }}>
      {basket.parts.slice(0, 4).map((p) => {
        const src = logoOf(p.t);
        return src ? <img key={p.t} src={src} alt={p.t} width={cell} height={cell} style={{ width: "100%", height: "100%", objectFit: "cover" }} /> : <span key={p.t} />;
      })}
    </span>
  );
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
        {eyebrow && <div className="eyebrow" style={{ marginBottom: 14 }}>{eyebrow}</div>}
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

export function Stat({ label, value, sub }: { label: string; value: ReactNode; sub?: ReactNode }) {
  return (
    <div>
      <div className="eyebrow" style={{ fontSize: 11 }}>
        {label}
      </div>
      <div className="num" style={{ fontSize: 22, fontWeight: 600, marginTop: 8 }}>
        {value}
      </div>
      {sub && <div style={{ fontSize: 13, marginTop: 2 }}>{sub}</div>}
    </div>
  );
}
