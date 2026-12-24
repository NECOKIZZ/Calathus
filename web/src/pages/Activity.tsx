import { useEffect, useState } from "react";
import { BasketMark, Shimmer, StockLogo, go } from "../components/shared";
import { CURRENT } from "../chains";
import { shares as fmtShares, usd } from "../data";
import { useActivity, type Act } from "../activity";

const ago = (at: number, now: number) => {
  const s = Math.max(0, now - at);
  return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.floor(s / 60)}m ago` : s < 86400 ? `${Math.floor(s / 3600)}h ago` : `${Math.floor(s / 86400)}d ago`;
};

const VERB: Record<Act["kind"], string> = { Mint: "Minted", Redeem: "Redeemed", Seed: "Seeded", Refund: "Refunded", Order: "Ordered", Cancel: "Cancelled" };

/** Live activity: every mint, redeem and seed as it happens, newest first (a Markets tab). */
export function ActivityTab() {
  const { acts, example, loading, error } = useActivity();
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const t = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(t);
  }, []);
  return (
    <div>
      <div className="act-head">
        {/* a pulsing Live mark only over activity read from the chain; the preview's stream says Example */}
        {example ? (
          <span className="act-live act-example">Example</span>
        ) : (
          <span className="act-live">
            <span className="act-dot" /> Live
          </span>
        )}
        {example && <span className="dim" style={{ fontSize: 13 }}>Example activity: the {CURRENT.name} preview has no contracts yet.</span>}
      </div>
      {error && <div className="modal-err">{error}</div>}
      <div className="table-scroll">
        <table className="table act-table">
          <thead>
            <tr>
              <th>Time</th>
              <th>Action</th>
              <th>Token</th>
              <th className="r">Shares</th>
              <th className="r">Value</th>
              <th className="r hide-sm">Paid with</th>
              <th className="r hide-md">Wallet</th>
            </tr>
          </thead>
          <tbody>
            {acts.map((a) => (
              <tr key={a.id} className="act-row" onClick={() => (a.basket ? go(`/basket/${a.basket.id}`) : a.itoken ? go(`/stock/${a.itoken.symbol}`) : undefined)}>
                <td className="dim num">{ago(a.at, now)}</td>
                <td>
                  <span className={`act-kind k-${a.kind.toLowerCase()}`}>{VERB[a.kind]}</span>
                </td>
                <td>
                  {a.basket ? (
                    <span className="cell-name">
                      <BasketMark basket={a.basket} size={26} />
                      <span style={{ fontWeight: 500 }}>{a.basket.symbol}</span>
                    </span>
                  ) : a.itoken ? (
                    <span className="cell-name">
                      <StockLogo t={a.itoken.stock} size={26} inverse />
                      <span style={{ fontWeight: 500 }}>{a.itoken.symbol}</span>
                    </span>
                  ) : (
                    <span className="dim">{a.label ?? "New basket"}</span>
                  )}
                </td>
                <td className="r num">{a.shares !== null ? fmtShares(a.shares) : "—"}</td>
                <td className="r num">{a.usd !== null ? usd(a.usd) : "—"}</td>
                <td className="r hide-sm">{a.paid ?? "—"}</td>
                <td className="r mono dim hide-md" style={{ fontSize: 12 }}>
                  {a.who}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!example && loading && acts.length === 0 && (
        <div style={{ display: "grid", gap: 10, marginTop: 12 }}>
          {[0, 1, 2, 3].map((i) => (
            <Shimmer key={i} w="100%" h={44} style={{ borderRadius: 10 }} />
          ))}
        </div>
      )}
      {!example && !loading && acts.length === 0 && <p className="dim" style={{ fontSize: 13, marginTop: 16 }}>Nothing yet.</p>}
    </div>
  );
}
