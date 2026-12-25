import { USES_DESK } from "./desk";
import { Footer, LandingNav, Nav, Tape, useRoute } from "./components/shared";
import { StockPage } from "./pages/Stocks";
import { Home, Faq } from "./pages/Home";
import { Builder } from "./pages/Create";
import { Markets } from "./pages/Markets";
import { SeedPage } from "./pages/Seeding";
import { BasketPage } from "./pages/Basket";
import { League } from "./pages/League";
import { Portfolio } from "./pages/Portfolio";
import { OutcomePage } from "./pages/Outcomes";
import { WalletModal } from "./components/WalletUi";
import { useBasketStatus } from "./baskets";
import { usePriceStatus } from "./prices";
import { CURRENT, DEPLOYMENT, LOCAL_FORK, SHOW_LEAGUE } from "./chains";
import { MobileTabs } from "./components/AppNav";
import { STOCKS } from "./data";
import "./app.css";

/** A thin line under the nav on a chain whose contracts aren't deployed yet: real prices, demo baskets. */
/** Only on a local fork, for testing: the preview itself says so where it matters (buttons that open
 *  when the chain goes live, "Example" on example numbers). */
function PreviewBar({ landing }: { landing: boolean }) {
  if (landing || !LOCAL_FORK || !DEPLOYMENT) return null;
  return (
    <div className="preview-bar">
      <div className="wrap">
        <span className="net-dot live" style={DEPLOYMENT ? undefined : { background: "transparent", boxShadow: "none", borderColor: "var(--text-3)" }} />
        {DEPLOYMENT ? (
          <span>
            <b style={{ color: "var(--text)", fontWeight: 500 }}>Local fork of {CURRENT.name}.</b> Test contracts on 127.0.0.1:8545.
          </span>
        ) : (
          <span>
            <b style={{ color: "var(--text)", fontWeight: 500 }}>{CURRENT.name} preview.</b> Stock prices are real; baskets are examples until the contracts go live.
          </span>
        )}
      </div>
    </div>
  );
}

/** A ticker from the address bar: NVDA, or an iToken in its own casing (iNVDA, however it was typed). */
function tickerFrom(raw?: string) {
  if (!raw) return undefined;
  const up = raw.toUpperCase();
  if (STOCKS[up]) return up;
  if (/^I/.test(up) && STOCKS[up.slice(1)]) return `i${up.slice(1)}`;
  return up;
}

function Create({ first }: { first?: string }) {
  return (
    <div className="wrap" style={{ paddingTop: 40 }}>
      <h1 className="display" style={{ fontSize: "clamp(32px, 6vw, 40px)" }}>
        Create a basket
      </h1>
      <p className="lead">2 to 10 stocks and iTokens. Weights from 5% to 50%. {USES_DESK ? "Seeded in HYPE or USDC." : "Seeded in dollars."}</p>
      <Builder key={first ?? ""} first={first} />
    </div>
  );
}

export default function App() {
  const route = useRoute();
  const landing = route.length === 0;
  useBasketStatus(); // re-render every page when the live baskets reload
  usePriceStatus(); //  and when live prices arrive from the feeds
  // Stocks, iTokens and Seeding used to be pages of their own; they're tabs on Markets now, and every
  // stock's page turns over to its iToken. The old addresses still open the right place.
  const page =
    route[0] === "activity" ? (
      <Markets tab="activity" />
    ) : route[0] === "markets" ? (
      <Markets tab={route[1]} />
    ) : route[0] === "basket" && route[1] ? (
      <BasketPage id={route[1]} />
    ) : route[0] === "stocks" || route[0] === "itokens" ? (
      <Markets tab="stocks" />
    ) : route[0] === "stock" && route[1] ? (
      <StockPage key={tickerFrom(route[1])?.replace(/^i/, "")} t={tickerFrom(route[1])!} />
    ) : route[0] === "outcome" && route[1] ? (
      <OutcomePage id={route[1]} />
    ) : route[0] === "league" ? (
      SHOW_LEAGUE ? <League /> : <Markets />
    ) : route[0] === "seed" && route[1] ? (
      <SeedPage id={route[1]} />
    ) : route[0] === "seeding" ? (
      <Markets tab="seeding" />
    ) : route[0] === "portfolio" ? (
      <Portfolio />
    ) : route[0] === "create" ? (
      <Create first={tickerFrom(route[1])} />
    ) : route[0] === "learn" ? (
      <Faq />
    ) : (
      <Home />
    );
  return (
    <>
      {/* the landing page has its own bar and no price tape: live numbers belong inside the app */}
      {landing ? <LandingNav /> : <Nav route={route} />}
      <PreviewBar landing={landing} />
      {!landing && <Tape />}
      <main className={landing ? undefined : "app-main"}>{page}</main>
      <Footer />
      {!landing && <MobileTabs route={route} />}
      <WalletModal />
    </>
  );
}
