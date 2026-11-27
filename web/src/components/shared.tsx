import { useEffect, useState, type ReactNode } from "react";
import { ChevronDown, Globe, Search, ArrowUpRight } from "lucide-react";
import { logoOf, type Basket } from "../data";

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
    <a href="#/" style={{ display: "inline-flex", alignItems: "center", gap: 10, color: "var(--white)" }} aria-label="Calathus home">
      <Mark size={28} />
      <span style={{ fontVariationSettings: '"wdth" 125', fontWeight: 600, letterSpacing: "0.22em", fontSize: 15 }}>CALATHUS</span>
    </a>
  );
}

// ------------------------------------------------------------------ nav
const LINKS = [
  { href: "#/markets", label: "Markets", key: "markets" },
  { href: "#/league", label: "League", key: "league" },
  { href: "#/create", label: "Create", key: "create" },
  { href: "#/learn", label: "Learn", key: "learn", menu: true },
];

export function Nav({ route }: { route: string[] }) {
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const on = () => setScrolled(window.scrollY > 8);
    on();
    window.addEventListener("scroll", on, { passive: true });
    return () => window.removeEventListener("scroll", on);
  }, []);
  return (
    <header className={`nav${scrolled ? " scrolled" : ""}`}>
      <Logo />
      <nav className="nav-links" aria-label="Main">
        {LINKS.map((l) => (
          <a key={l.key} href={l.href} className={route[0] === l.key ? "active" : undefined}>
            {l.label}
            {l.menu && <ChevronDown size={14} />}
          </a>
        ))}
      </nav>
      <div className="nav-right">
        <label className="search">
          <Search size={15} />
          <input placeholder="Search baskets or stocks" aria-label="Search" />
        </label>
        <a href="#/markets" className="hide-sm" style={{ fontSize: 15 }}>
          Log in
        </a>
        <a href="#/markets" className="btn btn-lime btn-sm">
          Connect wallet
        </a>
      </div>
    </header>
  );
}

// ------------------------------------------------------------------ footer
const COLS: { title: string; links: string[] }[] = [
  { title: "Product", links: ["Markets", "League", "Create a basket", "Redeem"] },
  { title: "Chains", links: ["Robinhood Chain", "Base", "Elysium"] },
  { title: "Developers", links: ["Docs", "Contracts", "GitHub"] },
  { title: "Company", links: ["About", "Careers", "Contact"] },
  { title: "Legal", links: ["Terms", "Privacy", "Risk disclosure"] },
];

export function Footer() {
  return (
    <footer className="footer">
      <div className="wrap">
        <div style={{ display: "grid", gridTemplateColumns: "1.3fr repeat(5, 1fr)", gap: 32 }} className="stack-sm">
          <div>
            <Logo />
            <p className="dim" style={{ margin: "18px 0 24px", fontSize: 13 }}>
              © 2026 Calathus
            </p>
            <button className="btn btn-line btn-sm" style={{ gap: 8, fontWeight: 400 }}>
              <Globe size={15} /> English / USD
            </button>
          </div>
          {COLS.map((c) => (
            <div key={c.title}>
              <h4>{c.title}</h4>
              <ul>
                {c.links.map((l) => (
                  <li key={l}>
                    <a href="#/">{l}</a>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
        <hr className="divider" style={{ margin: "56px 0 24px" }} />
        <p className="dim" style={{ fontSize: 12, maxWidth: 820, margin: 0, lineHeight: 1.6 }}>
          Baskets hold tokenized stocks issued by third parties. A basket is not a regulated fund. Not available to US persons. Capital is at risk.
        </p>
      </div>
    </footer>
  );
}

// ------------------------------------------------------------------ data cells
export function StockLogo({ t, size = 28 }: { t: string; size?: number }) {
  const src = logoOf(t);
  return (
    <span style={{ width: size, height: size, borderRadius: "50%", overflow: "hidden", background: "var(--white)", flex: "none", boxShadow: "0 0 0 2px var(--black)", display: "inline-block" }}>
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
        <span className="dim" style={{ fontSize: 12, marginLeft: 6 }}>
          +{basket.parts.length - max}
        </span>
      )}
    </span>
  );
}

/** A basket's mark: its symbol set in a forest square. Simple, never a gradient. */
export function BasketMark({ basket, size = 36 }: { basket: Basket; size?: number }) {
  return (
    <span
      style={{
        width: size,
        height: size,
        borderRadius: 8,
        background: "var(--forest)",
        color: "var(--lime)",
        display: "inline-grid",
        placeItems: "center",
        fontSize: size * 0.3,
        fontWeight: 700,
        fontVariationSettings: '"wdth" 125',
        letterSpacing: "0.02em",
        flex: "none",
      }}
    >
      {basket.symbol.slice(0, 3)}
    </span>
  );
}

export function Change({ v, digits = 2 }: { v: number; digits?: number }) {
  return <span className={v >= 0 ? "up num" : "down num"}>{`${v >= 0 ? "+" : "−"}${Math.abs(v).toFixed(digits)}%`}</span>;
}

export function Line({ data, w = 120, h = 36, color, stroke = 1.6 }: { data: number[]; w?: number; h?: number; color?: string; stroke?: number }) {
  const min = Math.min(...data);
  const max = Math.max(...data);
  const pts = data.map((v, i) => `${((i / (data.length - 1)) * w).toFixed(1)},${(h - ((v - min) / (max - min || 1)) * (h - 4) - 2).toFixed(1)}`);
  const up = data[data.length - 1] >= data[0];
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} style={{ display: "block" }} aria-hidden>
      <polyline points={pts.join(" ")} fill="none" stroke={color ?? (up ? "var(--lime)" : "var(--down)")} strokeWidth={stroke} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

export function SectionHead({ title, link }: { title: string; link?: { href: string; label: string } }) {
  return (
    <div style={{ display: "flex", alignItems: "end", justifyContent: "space-between", marginBottom: 32 }}>
      <h2 className="display h3">{title}</h2>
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
      <div className="dim" style={{ fontSize: 13 }}>
        {label}
      </div>
      <div className="num" style={{ fontSize: 22, fontWeight: 600, marginTop: 6 }}>
        {value}
      </div>
      {sub && <div style={{ fontSize: 13, marginTop: 2 }}>{sub}</div>}
    </div>
  );
}
