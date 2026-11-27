import { Footer, Nav, Tape, useRoute } from "./components/shared";
import { Stocks, StockPage } from "./pages/Stocks";
import { Home, Builder, Faq } from "./pages/Home";
import { Markets } from "./pages/Markets";
import { BasketPage } from "./pages/Basket";
import { League } from "./pages/League";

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
    ) : route[0] === "create" ? (
      <Create first={route[1]?.toUpperCase()} />
    ) : route[0] === "learn" ? (
      <Faq />
    ) : (
      <Home />
    );
  return (
    <>
      <Nav route={route} />
      <Tape />
      <main>{page}</main>
      <Footer />
    </>
  );
}
