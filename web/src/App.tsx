import { Footer, LandingNav, Nav, Tape, useRoute } from "./components/shared";
import { Stocks, StockPage } from "./pages/Stocks";
import { Home, Builder, Faq } from "./pages/Home";
import { Markets } from "./pages/Markets";
import { BasketPage } from "./pages/Basket";
import { League } from "./pages/League";
import { Portfolio } from "./pages/Portfolio";
import { Seeding } from "./pages/Seeding";
import { ITokens } from "./pages/ITokens";
import { WalletModal } from "./components/WalletUi";
import { useBasketStatus } from "./baskets";
import { usePriceStatus } from "./prices";
import { CURRENT, DEPLOYMENT, LOCAL_FORK } from "./chains";

/** A thin line under the nav on a chain whose contracts aren't deployed yet: real prices, demo baskets. */
function PreviewBar({ landing }: { landing: boolean }) {
  if (landing || (DEPLOYMENT && !LOCAL_FORK)) return null;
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

function Create({ first }: { first?: string }) {
  return (
    <div className="wrap" style={{ paddingTop: 40 }}>
      <h1 className="display" style={{ fontSize: 40 }}>
        Create a basket
      </h1>
      <p className="lead">3 to 10 stocks. Weights from 5% to 50%. A $10 seed.</p>
      <Builder key={first ?? ""} first={first} />
    </div>
  );
}

export default function App() {
  const route = useRoute();
  const landing = route.length === 0;
  useBasketStatus(); // re-render every page when the live baskets reload
  usePriceStatus(); //  and when live prices arrive from the feeds
  const page =
    route[0] === "markets" ? (
      <Markets />
    ) : route[0] === "basket" && route[1] ? (
      <BasketPage id={route[1]} />
    ) : route[0] === "stocks" ? (
      <Stocks />
    ) : route[0] === "stock" && route[1] ? (
      <StockPage t={route[1]} />
    ) : route[0] === "league" ? (
      <League />
    ) : route[0] === "itokens" ? (
      <ITokens />
    ) : route[0] === "seeding" ? (
      <Seeding />
    ) : route[0] === "portfolio" ? (
      <Portfolio />
    ) : route[0] === "create" ? (
      <Create first={route[1]?.toUpperCase()} />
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
      <main>{page}</main>
      <Footer />
      <WalletModal />
    </>
  );
}
