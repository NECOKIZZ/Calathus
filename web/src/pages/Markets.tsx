// Markets: the app's front door. It opens on making a basket, then everything there is to buy in tabs
// (like Montra's market list): Baskets, Stocks (each with its iToken), Seeding and New. The figures
// sit under the list. Each tab has its own address (#/markets/stocks) so a link can open it.
import { useState, type ReactNode } from "react";
import { Plus } from "lucide-react";
import { BASKETS, STOCKS, PRICES_AT, usd, type Basket } from "../data";
import { round } from "../league";
import { BasketTable } from "../components/BasketTable";
import { FlipCert } from "../components/Cert";
import { BasketMark, Change, Shimmer, Stat, go } from "../components/shared";
import { useBasketStatus } from "../baskets";
import { usePriceStatus } from "../prices";
import { CURRENT } from "../chains";
import { StocksTab } from "./Stocks";
import { ActivityTab } from "./Activity";
import { USES_DESK } from "../desk";
import { Seeding } from "./Seeding";
import { OutcomesTab } from "./Outcomes";
import { HAS_OUTCOMES } from "../outcomes";

// how the Baskets list can be ordered; every basket has these, made by anyone
const SORTS = ["Biggest", "Newest", "Best 30 days"] as const;
type SortKey = (typeof SORTS)[number];
const heldUsd = (b: Basket) => (b.address ? b.price * (b.supply ?? 0) : b.staked);
const month = (b: Basket) => (b.history.length > 1 ? b.history[b.history.length - 1] / b.history[0] - 1 : 0);
function sorted(by: SortKey) {
  // the factory lists baskets oldest first, so its order reversed is newest first
  const list = BASKETS.map((b, i) => ({ b, i }));
  if (by === "Newest") list.sort((x, y) => y.i - x.i);
  else if (by === "Best 30 days") list.sort((x, y) => month(y.b) - month(x.b));
  else list.sort((x, y) => heldUsd(y.b) - heldUsd(x.b));
  return list.map((x) => x.b);
}

export const MARKET_TABS = [
  { key: "baskets", label: "Baskets" },
  { key: "stocks", label: "Stocks" },
  { key: "seeding", label: "Seeding" },
  { key: "outcomes", label: "Outcomes" },
  { key: "new", label: "New" },
  { key: "activity", label: "Activity" },
] as const;
type TabKey = (typeof MARKET_TABS)[number]["key"];

/** A side list with a title row on a hairline (Montra's "Moving now"). */
function Rail({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", paddingBottom: 14 }}>
        <span style={{ fontWeight: 500 }}>{title}</span>
        {note && <span className="dim" style={{ fontSize: 13 }}>{note}</span>}
      </div>
      {children}
    </div>
  );
}

/** The first thing in the app: make your own basket. Three stock cards, the middle one showing its iToken. */
function CreateHero() {
  const picks = ["NVDA", "TSLA", "MSFT", "AMZN", "GOOGL", "META", "AAPL", "SPY"].filter((t) => STOCKS[t]).slice(0, 3);
  return (
    <section className="create-hero plate plate-lit">
      <div className="create-copy">
        <div className="eyebrow">Your own basket · {CURRENT.name}</div>
        <h1 className="display create-title">
          Build a basket <span className="serif">of stocks.</span>
        </h1>
        <p className="muted create-lead">Pick 2 to 10 stocks, set the weights and seed it{USES_DESK ? " with HYPE or USDC" : " in dollars"}. It's a token from its first block, and it always redeems for the stocks inside.</p>
        <div className="create-actions">
          <a className="btn btn-lime" href="#/create">
            <Plus size={16} /> Create a basket
          </a>
          <a className="btn-text link-u" href="#/learn">
            How baskets work
          </a>
        </div>
      </div>
      <div className="create-fan" aria-hidden>
        {picks.map((t, i) => (
          <div key={t} className={`create-fan-card c${i}`}>
            <FlipCert t={t} size="md" flipped={i === 1} />
          </div>
        ))}
      </div>
    </section>
  );
}

const hhmm = (t: number | string) => new Date(t).toUTCString().slice(17, 22);

export function Markets({ tab: tabIn }: { tab?: string }) {
  const tab: TabKey = (MARKET_TABS.find((x) => x.key === tabIn)?.key ?? "baskets") as TabKey;
  const st = useBasketStatus();
  const [by, setBy] = useState<SortKey>("Biggest");
  const r = round();
  const movers = [...BASKETS].sort((a, b) => Math.abs(b.change24h) - Math.abs(a.change24h)).slice(0, 5);
  const rows = sorted(by);
  // the factory lists baskets oldest first; the demo list is in the order they were "made"
  const newest = [...BASKETS].reverse().slice(0, 6);
  // held in baskets: from the chain when live (NAV × shares); a demo estimate in preview
  const tvl = BASKETS.reduce((s, b) => s + (b.address ? b.price * (b.supply ?? 0) : b.staked * 3.2), 0);
  const pst = usePriceStatus(); // re-renders when prices are read again
  const live = Object.values(STOCKS).some((x) => x.live);

  return (
    <div className="wrap mk">
      <CreateHero />

      {/* the market at a glance, under the banner and above the tabs */}
      <div className="mk-stats">
        <Stat label="Held in baskets" value={usd(tvl, 0)} sub={`${BASKETS.length} basket${BASKETS.length === 1 ? "" : "s"}`} />
        <Stat label="League pot" value={usd(r.pot)} sub={`Ends in ${r.endsIn}`} />
        <Stat label="Stocks" value={Object.keys(STOCKS).length} sub={`with ${CURRENT.priceSource} prices`} />
        <Stat
          label="Prices"
          value={pst.at ? hhmm(pst.at) : live ? "Live" : hhmm(PRICES_AT)}
          sub={pst.at ? `Last read, UTC · ${pst.stale ? "testnet prices aren't moving" : CURRENT.name}` : live ? `${CURRENT.priceSource} feeds · ${CURRENT.name}` : `UTC snapshot · ${CURRENT.name}`}
        />
      </div>

      <div className="mk-head">
        <h2 className="display mk-title">Markets</h2>
        <a className="btn btn-white btn-sm" href="#/create">
          <Plus size={15} /> Create a basket
        </a>
      </div>

      <div className="tabs mk-tabs" role="tablist" aria-label="Markets">
        {MARKET_TABS.filter((t) => t.key !== "outcomes" || HAS_OUTCOMES).map((t) => (
          <button key={t.key} role="tab" aria-selected={tab === t.key} className={tab === t.key ? "on" : undefined} onClick={() => go(t.key === "baskets" ? "/markets" : `/markets/${t.key}`)}>
            {t.label}
            {t.key === "baskets" && !st.loading && <span className="tab-n">{BASKETS.length}</span>}
            {t.key === "stocks" && <span className="tab-n">{Object.keys(STOCKS).length}</span>}
          </button>
        ))}
      </div>

      {/* a fixed floor, so switching tabs doesn't collapse the page while the next tab loads */}
      <div className="mk-body" style={{ minHeight: 560 }}>
        {tab === "baskets" && (
          <div className="mk-split">
            <div style={{ minWidth: 0 }}>
              <div className="mk-tools">
                <div className="filters" role="group" aria-label="Sort baskets">
                  {SORTS.map((x) => (
                    <button key={x} className={by === x ? "on" : undefined} aria-pressed={by === x} onClick={() => setBy(x)}>
                      {x}
                    </button>
                  ))}
                </div>
              </div>
              {rows.length ? <BasketTable rows={rows} compact /> : <EmptyBaskets />}
            </div>
            <aside className="mk-rail">
              <Rail title="Moving now" note="24h">
                {movers.map((b, i) => (
                  <div key={b.id} onClick={() => go(`/basket/${b.id}`)} className="mover">
                    <span className="dim" style={{ fontSize: 14 }}>{i + 1}</span>
                    <BasketMark basket={b} size={32} />
                    <span style={{ lineHeight: 1.3, minWidth: 0 }}>
                      <span style={{ display: "block", fontWeight: 500, fontSize: 15 }}>{b.name}</span>
                      <span className="dim" style={{ fontSize: 13 }}>{b.address ? `${b.parts.length} stocks` : `${b.holders} holders`}</span>
                    </span>
                    <span style={{ textAlign: "right", lineHeight: 1.3 }}>
                      <span className="num" style={{ display: "block", fontSize: 15 }}>{usd(b.price)}</span>
                      <Change v={b.change24h} />
                    </span>
                  </div>
                ))}
              </Rail>
            </aside>
          </div>
        )}
        {tab === "stocks" && <StocksTab />}
        {tab === "seeding" && <Seeding embedded />}
        {tab === "activity" && <ActivityTab />}
        {tab === "outcomes" && <OutcomesTab />}
        {tab === "new" && (
          <div style={{ marginTop: 16 }}>
            {newest.length ? <BasketTable rows={newest} compact /> : <EmptyBaskets />}
          </div>
        )}
      </div>

    </div>
  );
}

function EmptyBaskets() {
  // while the chain is still being read, show placeholders, never "no baskets yet"
  const st = useBasketStatus();
  if (st.loading)
    return (
      <div aria-label="Loading baskets" style={{ display: "grid", gap: 14, padding: "8px 0" }}>
        {[0, 1, 2].map((i) => (
          <Shimmer key={i} w="100%" h={52} style={{ borderRadius: 10 }} />
        ))}
      </div>
    );
  if (st.error)
    return (
      <div className="empty">
        <p className="muted" style={{ margin: 0 }}>Couldn't read the baskets on {CURRENT.name}: {st.error}</p>
      </div>
    );
  return (
    <div className="empty">
      <p className="muted" style={{ margin: 0 }}>No baskets on {CURRENT.name} yet.</p>
      <a className="btn btn-lime btn-sm" href="#/create">
        <Plus size={15} /> Be the first
      </a>
    </div>
  );
}
