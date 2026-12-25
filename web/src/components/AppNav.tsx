// The app's tabs on phones and tablets. Below 1100px the top bar has no room for its links, so the
// same few tabs sit along the bottom of the screen, with Create in the middle where a thumb finds it.
import { BarChart3, BookOpen, Plus, Trophy, Wallet } from "lucide-react";
import { MARKET_ROUTES } from "./shared";
import { SHOW_LEAGUE } from "../chains";

const TABS = [
  { href: "#/markets", label: "Markets", key: "markets", icon: BarChart3 },
  { href: "#/league", label: "League", key: "league", icon: Trophy },
  { href: "#/create", label: "Create", key: "create", icon: Plus },
  { href: "#/portfolio", label: "Portfolio", key: "portfolio", icon: Wallet },
  { href: "#/learn", label: "Docs", key: "learn", icon: BookOpen },
].filter((t) => SHOW_LEAGUE || t.key !== "league");

export function MobileTabs({ route }: { route: string[] }) {
  const on = (k: string) => route[0] === k || (k === "markets" && route[0] !== "create" && MARKET_ROUTES.includes(route[0]));
  return (
    <nav className="mtabs" aria-label="App">
      {TABS.map(({ href, label, key, icon: Icon }) => (
        <a key={key} href={href} className={`${key === "create" ? "mtab-create " : ""}${on(key) ? "on" : ""}`} aria-current={on(key) ? "page" : undefined}>
          <span className="mtab-ico">
            <Icon size={key === "create" ? 20 : 18} strokeWidth={1.8} />
          </span>
          <span className="mtab-l">{label}</span>
        </a>
      ))}
    </nav>
  );
}
