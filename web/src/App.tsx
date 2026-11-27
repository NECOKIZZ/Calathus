import { Footer, Nav, useRoute } from "./components/shared";
import { Home, Builder, Faq } from "./pages/Home";
import { Markets } from "./pages/Markets";
import { BasketPage } from "./pages/Basket";
import { League } from "./pages/League";

function Create() {
  return (
    <div className="wrap" style={{ paddingTop: 40 }}>
      <h1 className="display" style={{ fontSize: 40 }}>
        Create a basket
      </h1>
      <p className="lead">3 to 10 stocks. Weights from 5% to 50%. A $10 seed.</p>
      <Builder />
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
    ) : route[0] === "league" ? (
      <League />
    ) : route[0] === "create" ? (
      <Create />
    ) : route[0] === "learn" ? (
      <Faq />
    ) : (
      <Home />
    );
  return (
    <>
      <Nav route={route} />
      <main>{page}</main>
      <Footer />
    </>
  );
}
