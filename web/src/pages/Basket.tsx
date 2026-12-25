import { useEffect, useState } from "react";
import { ChevronRight } from "lucide-react";
import { BASKETS, CHAIN, MODE_LABEL, MODE_NOTE, PREVIEW, STOCKS, tracking, usd } from "../data";
import { TradePanel } from "../components/TradePanel";
import { useBasketStatus } from "../baskets";
import { TokenCert } from "../components/Cert";
import { BasketMark, Change, Line, Reveal, Stat, go, Shimmer } from "../components/shared";
import { CURRENT, SHOW_LEAGUE } from "../chains";
import { CopyAddress } from "./Stocks";
import { WeightBar } from "../components/WeightBar";
import { Steps } from "../components/Steps";
import { basketTokens, settleBasketOutcome, type Step } from "../onchain";
import { HAS_OUTCOMES, readOutcomes, type OutcomeSide } from "../outcomes";
import { friendly } from "../wallet";


/** Two series on one scale: the token's market price and its NAV (what's inside). */
function DualChart({ market, nav, h = 300 }: { market: number[]; nav: number[]; h?: number }) {
  const w = 760;
  const all = [...market, ...nav];
  const min = Math.min(...all);
  const max = Math.max(...all);
  const y = (v: number) => h - ((v - min) / (max - min || 1)) * (h - 20) - 10;
  const pts = (d: number[]) => d.map((v, i) => `${((i / (d.length - 1)) * w).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  const last = (d: number[]) => [w, y(d[d.length - 1])];
  return (
    <svg width="100%" height={h} viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-label="Token price and NAV">
      {[0, 1, 2, 3, 4].map((i) => (
        <line key={i} x1="0" x2={w} y1={(i * (h - 1)) / 4 + 0.5} y2={(i * (h - 1)) / 4 + 0.5} stroke="var(--line)" vectorEffect="non-scaling-stroke" />
      ))}
      <polyline points={pts(nav)} fill="none" stroke="var(--accent)" strokeWidth="2" strokeDasharray="5 5" vectorEffect="non-scaling-stroke" />
      <polyline points={pts(market)} fill="none" stroke="var(--text)" strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
      <circle cx={last(market)[0] - 3} cy={last(market)[1]} r="4" fill="var(--text)" />
    </svg>
  );
}

function Score({ v }: { v: number }) {
  return (
    <div>
      <div className="muted" style={{ fontSize: 14 }}>
        Tracking score
      </div>
      <div style={{ display: "flex", alignItems: "baseline", gap: 6, marginTop: 6 }}>
        <span className="figure" style={{ fontSize: 56 }}>
          {v.toFixed(1)}
        </span>
        <span className="mono dim">/ 100</span>
      </div>
      <div style={{ display: "flex", gap: 3, marginTop: 10 }}>
        {Array.from({ length: 20 }, (_, i) => (
          <span key={i} style={{ flex: 1, height: 6, background: i < Math.round(v / 5) ? "var(--text)" : "var(--line-2)" }} />
        ))}
      </div>
    </div>
  );
}

export function BasketPage({ id }: { id: string }) {
  const st = useBasketStatus();
  const b = BASKETS.find((x) => x.id === id.toLowerCase()) ?? (PREVIEW ? BASKETS[0] : undefined);
  if (!b && st.loading)
    return (
      <div className="wrap" style={{ padding: "80px 0", display: "grid", gap: 20 }}>
        <Shimmer w={180} h={14} />
        <Shimmer w="60%" h={48} />
        <Shimmer w="100%" h={240} style={{ borderRadius: 16 }} />
      </div>
    );
  if (!b && st.loading)
    return (
      <div className="wrap" style={{ padding: "80px 0", display: "grid", gap: 20 }}>
        <Shimmer w={180} h={14} />
        <Shimmer w="60%" h={48} />
        <Shimmer w="100%" h={240} style={{ borderRadius: 16 }} />
      </div>
    );
  if (!b)
    return (
      <div className="wrap" style={{ padding: "120px 0" }}>
        <div className="eyebrow">Not found</div>
        <h1 className="display" style={{ fontSize: 48, marginTop: 16 }}>
          {"No such basket on " + CHAIN.name}
        </h1>
        {st.error && <p className="muted">{st.error}</p>}
      </div>
    );
  return <BasketView b={b} />;
}

function BasketView({ b }: { b: (typeof BASKETS)[number] }) {
  const tr = tracking(b);
  const [range, setRange] = useState<"7D" | "30D">("30D");
  const sl = range === "7D" ? -7 : 0;
  const market = tr.market.slice(sl);
  const nav = tr.nav.slice(sl);
  const live = !!b.address;
  const price = live ? b.price : tr.market[tr.market.length - 1];
  const navNow = tr.nav[tr.nav.length - 1];
  const month = (b.history[b.history.length - 1] / b.history[0] - 1) * 100;
  // shares out: the vault's own supply once live; on the preview, the League stake at today's price
  const supplyNow = live ? b.supply ?? 0 : price > 0 ? b.staked / price : 0;

  return (
    <div className="wrap" style={{ paddingTop: 32 }}>
      <div className="mono dim" style={{ fontSize: 12, display: "flex", alignItems: "center", gap: 6, letterSpacing: "0.08em" }}>
        <a href="#/markets">MARKETS</a> <ChevronRight size={13} /> <span className="muted">{b.name.toUpperCase()}</span>
      </div>

      {/* header, like a token page: the basket as one token and its name */}
      <header className="tok-head" style={{ marginTop: 32 }}>
        <BasketMark basket={b} size={72} />
        <div style={{ minWidth: 0 }}>
          <h1 className="display tok-title">
            {b.name} <span className="dim" style={{ fontFamily: "var(--f-text)", fontSize: 20, letterSpacing: 0 }}>{b.symbol}</span>
          </h1>
          {/* the contract on the same line as the creator and the Wild/Balanced tag */}
          <div className="tok-sub" style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: "6px 10px" }}>
            <span>{[b.creator && `by ${b.creator}`, MODE_LABEL[b.mode]].filter(Boolean).join(" · ")}</span>
            <span aria-hidden>·</span>
            {b.address ? <CopyAddress a={b.address} /> : <span className="dim">Contract deployed at launch</span>}
          </div>
        </div>
      </header>
      <div className="tok-meta">
        <span className="dim" title={MODE_NOTE[b.mode]}>
          {MODE_LABEL[b.mode]}: {MODE_NOTE[b.mode].split(".")[0].toLowerCase()}
        </span>
      </div>
      <WeightBar parts={b.parts} />
      {b.address && HAS_OUTCOMES && <SettleOutcomes basket={b.address as `0x${string}`} />}
      <div style={{ display: "flex", alignItems: "baseline", gap: 16, marginTop: 36, flexWrap: "wrap" }}>
        <span className="figure" style={{ fontSize: 64 }}>
          {usd(price)}
        </span>
        {(!live || b.history.length > 2) && <Change v={b.change24h} />}
        <span className="dim" style={{ fontSize: 14, display: live ? "none" : undefined }}>
          NAV {usd(navNow)} · {tr.premiumNow >= 0 ? "+" : "−"}
          {Math.abs(tr.premiumNow).toFixed(2)}% {tr.premiumNow >= 0 ? "premium" : "discount"}
        </span>
      </div>
      <div className="stack-sm" style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 32, marginTop: 40 }}>
        <Stat
          label="Circulating supply"
          value={supplyNow.toLocaleString("en-US", { maximumFractionDigits: supplyNow >= 100 ? 0 : 2 })}
          size={32}
          sub={live ? "Minted minus redeemed" : "Minted minus redeemed, example"}
        />
        <Stat label="Held inside" value={usd((live ? b.price : navNow) * supplyNow, 0)} size={32} sub={`${b.parts.length} stocks at the price feed`} />
        <Stat label="30 days" value={<Change v={month} digits={1} />} size={32} sub={live ? undefined : "Example"} />
        {SHOW_LEAGUE && <Stat label="In League" value={usd(b.staked, 0)} size={32} sub="Staked behind it this week" />}
      </div>

      {/* the creator's case */}
      {b.thesis && (
        <section className="thesis">
          <div className="eyebrow">The thesis{b.creator ? ` · ${b.creator}` : ""}</div>
          <blockquote>{b.thesis}</blockquote>
          {b.address && <div className="mono dim" style={{ fontSize: 11, marginTop: 16 }}>WRITTEN INTO THE BASKET AT CREATION · CAN'T BE EDITED</div>}
        </section>
      )}

      {/* token vs what's inside, and trade */}
      <div className="stack-sm" style={{ display: "grid", gridTemplateColumns: "1fr 380px", gap: 24, marginTop: 64, position: "relative" }}>
        {b.address ? (
          <LiveFacts b={b} />
        ) : (
          <div>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "end", flexWrap: "wrap", gap: 16 }}>
            <div>
              <div className="display" style={{ fontSize: 36 }}>
                Token vs <span className="serif">what's inside</span>
              </div>
              <div style={{ display: "flex", gap: 20, marginTop: 14, fontSize: 13 }} className="muted">
                <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                  <span style={{ width: 16, height: 2, background: "var(--text)" }} /> ${b.symbol} price
                </span>
                <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                  <span style={{ width: 16, height: 0, borderTop: "2px dashed var(--accent)" }} /> NAV (the stocks inside)
                </span>
              </div>
            </div>
            <div className="filters">
              {(["7D", "30D"] as const).map((r) => (
                <button key={r} className={range === r ? "on" : undefined} onClick={() => setRange(r)}>
                  {r}
                </button>
              ))}
            </div>
          </div>
          <div style={{ marginTop: 28 }}>
            <DualChart market={market} nav={nav} />
          </div>
          <div className="stack-sm" style={{ display: "grid", gridTemplateColumns: "1.3fr 1fr 1fr 1fr", gap: 28, marginTop: 32, alignItems: "end" }}>
            <div className="ruled">
              <Score v={tr.score} />
            </div>
            <Stat label="Premium now" value={`${tr.premiumNow >= 0 ? "+" : "−"}${Math.abs(tr.premiumNow).toFixed(2)}%`} />
            <Stat label="Avg gap, 30d" value={`${tr.meanAbs.toFixed(2)}%`} />
            <Stat label="Max gap, 30d" value={`${tr.maxAbs.toFixed(2)}%`} />
          </div>
          <p className="dim" style={{ fontSize: 13, margin: "20px 0 0" }}>
            Anyone can mint or redeem at NAV, so the gap stays small. Market series is demo data until the token trades.
          </p>
        </div>
        )}

        <TradePanel b={b} />
      </div>

      {/* inside, as certificates */}
      <section style={{ marginTop: 96 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "end" }}>
          <div>
            <div className="eyebrow">Inside · {MODE_LABEL[b.mode]}</div>
            <h2 className="display h3" style={{ marginTop: 16 }}>
              {b.parts.length} stocks, <span className="serif">held for you.</span>
            </h2>
          </div>
          <span className="mono dim hide-sm" style={{ fontSize: 12 }}>
            REDEEM ANY TIME · NO FEE
          </span>
        </div>
        <div style={{ display: "flex", gap: 20, marginTop: 36, flexWrap: "wrap" }}>
          {b.parts.map((p, i) => (
            <Reveal key={p.t} delay={i * 80}>
              <TokenCert t={p.t} size="md" weight={p.w} onClick={() => go(`/stock/${p.t}`)} />
              <div style={{ marginTop: 16, height: 2, background: "var(--line-2)" }}>
                <div style={{ height: 2, width: `${p.w * 2}%`, maxWidth: "100%", background: "var(--text)" }} />
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13, marginTop: 10 }}>
                <span className="muted">{p.w}% weight</span>
                <span>{usd((navNow * p.w) / 100)}</span>
              </div>
            </Reveal>
          ))}
        </div>
      </section>

      <section style={{ marginTop: 96 }}>
        <div className="stack-sm" style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 32 }}>
          {[
            ["01", MODE_LABEL[b.mode], MODE_NOTE[b.mode]],
            ["02", "Redeem", "Burn the token, receive the stocks. No fee."],
            ["03", "Priced live", `${CURRENT.priceSource} prices for ${b.parts.map((p) => p.t).join(", ")}.`],
          ].map(([n, k, t]) => (
            <div key={k} className="ruled">
              <div className="rank">{Number(n)}</div>
              <div className="display" style={{ fontSize: 30, marginTop: 20 }}>{k}</div>
              <div className="muted" style={{ marginTop: 8, fontSize: 15 }}>
                {t}
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}

/** A live basket before it has history: what one share holds, right now, from the chain. */
function LiveFacts({ b }: { b: (typeof BASKETS)[number] }) {
  return (
    <div>
      <div className="display" style={{ fontSize: 36 }}>
        One share, <span className="serif">right now</span>
      </div>
      <p className="muted" style={{ fontSize: 15, margin: "14px 0 28px", maxWidth: 560, lineHeight: 1.5 }}>
        Read from the basket's contract on {CHAIN.name}.{" "}
        {b.history.length > 2
          ? `The line is what one share's stocks were worth at each day's close for the last ${b.history.length} days, from the price feeds.`
          : "Its history appears once prices load from the feeds."}
      </p>
      {b.history.length > 2 && (
        <div style={{ marginBottom: 28 }}>
          <div style={{ display: "flex", alignItems: "baseline", gap: 14, marginBottom: 12 }}>
            <span className="mono dim" style={{ fontSize: 11 }}>
              NAV · {b.history.length} DAYS
            </span>
            <Change v={(b.history[b.history.length - 1] / b.history[0] - 1) * 100} digits={1} />
          </div>
          <Line data={b.history} w={760} h={180} stroke={2} />
        </div>
      )}
      <div style={{ borderTop: "1px solid var(--line-2)" }}>
        {b.parts.map((p) => {
          const s = STOCKS[p.t];
          return (
            <div key={p.t} className="hold-row" style={{ display: "grid", gap: 16, padding: "16px 0", borderBottom: "1px solid var(--line)", fontSize: 15 }}>
              <a href={`#/stock/${p.t}`}>
                <b style={{ fontWeight: 600 }}>{p.t}</b> <span className="dim mono" style={{ fontSize: 12 }}>{s?.symbol}</span>
              </a>
              <span className="num muted" style={{ textAlign: "right" }}>
                {p.w}%
              </span>
              <span className="num" style={{ textAlign: "right" }}>
                {usd((b.price * p.w) / 100)}
              </span>
            </div>
          );
        })}
        <div style={{ display: "grid", gridTemplateColumns: "1fr 140px", padding: "16px 0", fontSize: 15 }}>
          <span className="muted">NAV per share</span>
          <span className="num" style={{ textAlign: "right", fontWeight: 600 }}>
            {usd(b.price)}
          </span>
        </div>
      </div>
    </div>
  );
}

/** A settled outcome token in this basket: anyone can turn it into USDC for the basket (a loser just
 *  drops out). The cash waits for the next rebalance. */
function SettleOutcomes({ basket }: { basket: `0x${string}` }) {
  const [due, setDue] = useState<OutcomeSide[]>([]);
  const [steps, setSteps] = useState<Step[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let on = true;
    Promise.all([basketTokens(basket), readOutcomes()]).then(([ts, outs]) => {
      const held = new Set(ts.map((t) => t.toLowerCase()));
      on && setDue(outs.filter((o) => o.status === "settled" && held.has(o.address.toLowerCase())));
    }, () => undefined);
    return () => {
      on = false;
    };
  }, [basket, tick]);
  if (!due.length) return null;
  return (
    <div className="plate" style={{ padding: 16, marginTop: 20, display: "grid", gap: 10, fontSize: 13.5 }}>
      {due.map((o) => (
        <div key={o.address} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
          <span>
            <span className="nocase">{o.symbol}</span> settled{o.payout ? ` at ${usd(o.payout)}` : " at $0"}.
          </span>
          <button
            className="btn btn-white btn-sm"
            disabled={busy}
            onClick={async () => {
              setErr(null);
              setBusy(true);
              try {
                await settleBasketOutcome(basket, o.address, setSteps);
                setTick((x) => x + 1);
              } catch (e) {
                setErr(friendly(e));
              } finally {
                setBusy(false);
              }
            }}
          >
            {o.payout ? "Settle to USDC" : "Drop it"}
          </button>
        </div>
      ))}
      {steps.length > 0 && <Steps steps={steps} />}
      {err && <div className="modal-err">{err}</div>}
    </div>
  );
}
