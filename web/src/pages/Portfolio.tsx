import { useEffect, useState } from "react";
import { formatUnits } from "viem";
import { BASKETS, CHAIN, PREVIEW, STOCKS, shares as fmtShares, stockByToken, usd } from "../data";
import { CURRENT } from "../chains";
import { LIVE, reloadBaskets, useBasketStatus } from "../baskets";
import { ZAP, claimOwed, dollarBalance, readPositions, type Position, type Step } from "../onchain";
import { friendly, onRightChain, openWallet, switchNetwork, useWallet } from "../wallet";
import { BasketMark, Change, Stat, go, Shimmer } from "../components/shared";
import { Steps } from "../components/Steps";
import { refreshITokens, useITokens } from "../itokenView";

/** Your baskets and iTokens on this chain: shares, what they're worth now, and anything set aside for you to claim. */
export function Portfolio() {
  const w = useWallet();
  const st = useBasketStatus();
  const [pos, setPos] = useState<Position[] | null>(null);
  const [cash, setCash] = useState<bigint | null>(null);
  const [steps, setSteps] = useState<Step[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const ready = !!w.address && onRightChain(w) && !PREVIEW;
  const it = useITokens();

  useEffect(() => {
    setPos(null);
    if (!ready) return;
    // a failed read shows as an error with an empty list, never as a page stuck on "…"
    readPositions(w.address!, [...LIVE.values()]).then(setPos, (e) => (setErr(friendly(e)), setPos([])));
    dollarBalance(w.address!).then(setCash, () => setCash(null));
    void refreshITokens(w.address!);
  }, [ready, w.address, st.version, steps.length]);

  // iTokens the wallet holds, at the token's own value per share
  const iRows = it.live
    .filter((x) => x.held && x.held > 0n)
    .map((x) => {
      const sh = Number(x.held) / 1e18;
      const nav = x.navUsd ?? x.lastNavUsd ?? 0;
      return { x, sh, value: sh * nav, change: -(STOCKS[x.stock]?.change24h ?? 0) };
    });

  const rows = (pos ?? []).map((p) => {
    const b = BASKETS.find((x) => x.address?.toLowerCase() === p.basket.address.toLowerCase());
    const sh = Number(p.shares) / 1e18;
    return { p, b, sh, value: b ? sh * b.price : 0 };
  });
  const total = rows.reduce((s, r) => s + r.value, 0) + iRows.reduce((s, r) => s + r.value, 0);
  const dayAgo =
    rows.reduce((s, r) => s + (r.b ? r.value / (1 + r.b.change24h / 100) : 0), 0) +
    iRows.reduce((s, r) => s + r.value / (1 + r.change / 100), 0);
  const held = rows.filter((r) => r.sh > 0).length + iRows.length;
  const owed = rows.flatMap((r) => r.p.owed.map((o) => ({ ...o, basket: r.p.basket })));

  async function claim(basket: `0x${string}`, token: `0x${string}`) {
    setErr(null);
    try {
      await claimOwed(basket, token, w.address!, setSteps);
      await reloadBaskets();
    } catch (e) {
      setErr(friendly(e));
    }
  }

  return (
    <div className="wrap" style={{ paddingTop: 40 }}>
      <h1 className="display" style={{ fontSize: 56 }}>
        Your <span className="serif">portfolio</span>
      </h1>
      <p className="lead">On {CURRENT.name}. Baskets redeem for the stocks inside, and iTokens sell back for dollars, any time.</p>

      {PREVIEW ? (
        <div className="ruled" style={{ marginTop: 40, maxWidth: 640 }}>
          <p className="muted" style={{ fontSize: 15 }}>
            {CURRENT.name} isn't live yet, so there's nothing to hold here. Switch to a live network, or come back when it opens.
          </p>
        </div>
      ) : !w.address ? (
        <div className="ruled" style={{ marginTop: 40, maxWidth: 640 }}>
          <p className="muted" style={{ fontSize: 15, marginBottom: 20 }}>
            Connect a wallet to see your baskets and iTokens.
          </p>
          <button className="btn btn-white" onClick={openWallet}>
            Connect wallet
          </button>
        </div>
      ) : !onRightChain(w) ? (
        <div className="ruled" style={{ marginTop: 40, maxWidth: 640 }}>
          <button className="btn btn-lime" onClick={() => switchNetwork().catch((e) => setErr(friendly(e)))}>
            Switch to {CURRENT.short}
          </button>
        </div>
      ) : (
        <>
          <div className="stack-sm" style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 32, marginTop: 48 }}>
            <Stat label="Worth now" value={pos ? usd(total) : <Shimmer w={110} h="0.9em" />} sub={pos && dayAgo ? <Change v={(total / dayAgo - 1) * 100} /> : undefined} />
            <Stat label="Holdings" value={pos ? held : <Shimmer w={40} h="0.9em" />} sub={pos ? `${rows.filter((r) => r.sh > 0).length} baskets · ${iRows.length} iTokens` : undefined} />
            <Stat label={`${ZAP?.dollar.symbol ?? CHAIN.dollar} in wallet`} value={cash === null ? "—" : usd(Number(formatUnits(cash, ZAP?.dollar.decimals ?? 6)))} />
            <Stat label="To claim" value={owed.length} sub={owed.length ? "set aside while paused" : "nothing waiting"} />
          </div>

          <section style={{ marginTop: 64 }}>
            {!pos && (
              <div style={{ display: "grid", gap: 12 }}>
                {[0, 1].map((i) => (
                  <Shimmer key={i} w="100%" h={64} style={{ borderRadius: 14 }} />
                ))}
              </div>
            )}
            {pos && held === 0 && (
              <div className="ruled" style={{ maxWidth: 640 }}>
                <p className="muted" style={{ fontSize: 15, marginBottom: 20 }}>
                  No baskets or iTokens yet.
                </p>
                <a className="btn btn-white" href="#/markets">
                  Browse baskets
                </a>
              </div>
            )}
            {rows
              .filter((r) => r.sh > 0)
              .sort((a, b) => b.value - a.value)
              .map(({ p, b, sh, value }) => (
                <div key={p.basket.address} className="pf-row" onClick={() => go(`/basket/${p.basket.address.toLowerCase()}`)}>
                  {b ? <BasketMark basket={b} size={40} /> : <span />}
                  <div>
                    <div style={{ fontWeight: 500 }}>
                      {p.basket.name} <span className="dim mono" style={{ fontSize: 12 }}>{p.basket.symbol}</span>
                    </div>
                    <div className="dim" style={{ fontSize: 13, marginTop: 4 }}>
                      {p.basket.tokens.map((t) => stockByToken(t)?.ticker ?? "?").join(" · ")}
                    </div>
                  </div>
                  <div className="num muted" style={{ textAlign: "right" }}>
                    {fmtShares(sh)} shares
                  </div>
                  <div className="num" style={{ textAlign: "right", fontWeight: 600 }}>
                    {usd(value)}
                  </div>
                  <div style={{ textAlign: "right" }}>{b && <Change v={b.change24h} />}</div>
                </div>
              ))}
          </section>

          {iRows.length > 0 && (
            <section style={{ marginTop: 48 }}>
              <div className="eyebrow">iTokens</div>
              {iRows
                .sort((a, b) => b.value - a.value)
                .map(({ x, sh, value, change }) => (
                  <div key={x.token} className="pf-row" onClick={() => go(`/stock/${x.symbol}`)}>
                    <span />
                    <div>
                      <div style={{ fontWeight: 500 }}>
                        {x.symbol} <span className="dim mono" style={{ fontSize: 12 }}>−1× {x.stock}</span>
                      </div>
                      <div className="dim" style={{ fontSize: 13, marginTop: 4 }}>
                        {x.navUsd === null ? "Settling, last price shown" : `$${(x.navUsd ?? 0).toFixed(4)} a share`}
                      </div>
                    </div>
                    <div className="num muted" style={{ textAlign: "right" }}>
                      {fmtShares(sh)} shares
                    </div>
                    <div className="num" style={{ textAlign: "right", fontWeight: 600 }}>
                      {usd(value)}
                    </div>
                    <div style={{ textAlign: "right" }}>
                      <Change v={change} />
                    </div>
                  </div>
                ))}
            </section>
          )}

          {owed.length > 0 && (
            <section style={{ marginTop: 64 }}>
              <div className="eyebrow">Set aside for you</div>
              <p className="muted" style={{ fontSize: 14, maxWidth: 620, margin: "12px 0 20px" }}>
                These stocks couldn't be sent when you redeemed (their issuer had paused them). They're yours; claim them once the stock moves again.
              </p>
              {owed.map((o) => {
                const s = stockByToken(o.token);
                return (
                  <div key={o.basket.address + o.token} className="pf-row" style={{ cursor: "default" }}>
                    <span />
                    <div>
                      <b style={{ fontWeight: 600 }}>{s?.ticker ?? o.token.slice(0, 8)}</b> <span className="dim">from {o.basket.name}</span>
                    </div>
                    <div className="num muted" style={{ textAlign: "right" }}>
                      {(Number(o.amount) / 10 ** (s?.decimals ?? 18)).toFixed(6)}
                    </div>
                    <div className="num" style={{ textAlign: "right" }}>
                      {s ? usd((Number(o.amount) / 10 ** s.decimals) * s.price) : "—"}
                    </div>
                    <div style={{ textAlign: "right" }}>
                      <button className="btn btn-line btn-sm" onClick={() => claim(o.basket.address, o.token)}>
                        Claim
                      </button>
                    </div>
                  </div>
                );
              })}
            </section>
          )}
          {steps.length > 0 && <Steps steps={steps} />}
          {err && <div className="modal-err">{err}</div>}
        </>
      )}
      <div style={{ height: 80 }} />
    </div>
  );
}
