import { useEffect, useState } from "react";
import { parseUnits, type Address } from "viem";
import { BASKETS, shares as fmtShares, usd } from "../data";
import { CURRENT } from "../chains";
import { LIVE, useBasketStatus } from "../baskets";
import { readLeague, readPositions, readStakes, leagueClaim, leagueStake, leagueUnstake, type LeagueState, type Position, type StakePosition, type Step } from "../onchain";
import { friendly, onRightChain, openWallet, switchNetwork, useWallet } from "../wallet";
import { BasketMark, Change, Shimmer, Stat, go } from "../components/shared";
import { Picker } from "../components/Picker";
import { Steps } from "../components/Steps";

const TAKE = 0.1;
const EXP = 6;

/** The League on a chain where it's deployed: the round, its pot, a live (unofficial) table, your stakes. */
export function LeagueLive() {
  const w = useWallet();
  const st = useBasketStatus();
  const [L, setL] = useState<LeagueState | null>(null);
  const [mine, setMine] = useState<StakePosition[] | null>(null);
  const [held, setHeld] = useState<Position[] | null>(null);
  const [pick, setPick] = useState<string>("");
  const [amt, setAmt] = useState("");
  const [steps, setSteps] = useState<Step[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const ready = !!w.address && onRightChain(w);

  useEffect(() => {
    readLeague().then(setL, (e) => setErr(friendly(e)));
  }, [st.version, steps.length]);
  useEffect(() => {
    setMine(null);
    setHeld(null);
    if (!ready) return;
    readStakes(w.address!).then(setMine, () => setMine([]));
    readPositions(w.address!, [...LIVE.values()]).then((p) => setHeld(p.filter((x) => x.shares > 0n)), () => setHeld([]));
  }, [ready, w.address, st.version, steps.length]);

  if (!L) return <LeagueShimmer err={err} />;

  const now = Date.now() / 1000;
  const elapsed = Math.min(1, Math.max(0, (now - L.start) / (L.end - L.start)));
  const daysIn = Math.floor((now - L.start) / 86_400);
  // the live table: each League basket's counted stake, valued now, and its return since the round began
  const rows = L.baskets
    .map((x) => {
      const b = BASKETS.find((y) => y.address?.toLowerCase() === x.address.toLowerCase());
      if (!b) return null;
      const h = b.history;
      const startNav = h.length > daysIn + 1 ? h[h.length - 1 - daysIn - 1] : h[0];
      const ret = startNav ? (b.price / startNav - 1) * 100 : 0;
      const staked = (Number(x.counted) / 1e18) * b.price;
      const pot = ((Number(x.counted) * L.fundingPpm) / 1e6 * elapsed + Number(x.leftover)) / 1e18 * b.price;
      return { b, ret, staked, pot };
    })
    .filter((x): x is NonNullable<typeof x> => !!x);
  const pot = rows.reduce((s, x) => s + x.pot, 0);
  const totalStaked = rows.reduce((s, x) => s + x.staked, 0);
  const el = rows.filter((x) => x.staked >= Math.max(500, 0.01 * totalStaked)).sort((a, b) => b.ret - a.ret);
  const best = el[0]?.ret ?? 0;
  const k = Math.floor(el.length / 2) + 1;
  const m = [...el.map((x) => best - x.ret)].sort((a, b) => a - b)[k - 1] ?? 0;
  const scored = el.map((x) => {
    const D = best - x.ret;
    const wins = el.length >= 4 && m > 0 && D < m;
    return { ...x, wins, weight: wins ? x.staked * Math.pow(1 / (1 + D / m), EXP) : 0 };
  });
  const W = scored.reduce((s, x) => s + x.weight, 0) || 1;
  const left = L.end - now;

  async function act(f: () => Promise<void>) {
    setErr(null);
    if (!w.address) return openWallet();
    if (!onRightChain(w)) return switchNetwork().catch((e) => setErr(friendly(e)));
    setBusy(true);
    try {
      await f();
      setAmt("");
    } catch (e) {
      setErr(friendly(e));
    } finally {
      setBusy(false);
    }
  }
  const pickPos = held?.find((h) => h.basket.address === pick);

  return (
    <div className="wrap" style={{ paddingTop: 40 }}>
      <div className="eyebrow">Round {L.round} · {CURRENT.name}</div>
      <h1 className="display" style={{ fontSize: 56, marginTop: 16 }}>
        The <span className="serif">League</span>
      </h1>
      <p className="lead" style={{ maxWidth: 600 }}>
        Stake basket shares. The best baskets of the week split the pot.
      </p>
      <div className="stack-sm" style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 32, marginTop: 48 }}>
        <Stat label="Pot so far" value={usd(pot)} sub="in basket shares, redeemed at settlement" />
        <Stat label="Ends in" value={left > 0 ? `${Math.floor(left / 86_400)}d ${Math.floor((left % 86_400) / 3_600)}h` : "settling"} sub={new Date(L.end * 1000).toUTCString().slice(0, 22)} />
        <Stat label="Staked" value={usd(totalStaked, 0)} sub={`${rows.length} basket${rows.length === 1 ? "" : "s"}`} />
        <Stat label="Counting" value={`${el.length}`} sub={el.length >= 4 ? "eligible baskets" : "4 needed, or the round is void"} />
      </div>

      <div style={{ overflowX: "auto", margin: "72px -12px 0" }}>
        <table className="table">
          <thead>
            <tr>
              <th style={{ width: 32 }}>#</th>
              <th>Basket</th>
              <th className="num">This round</th>
              <th className="num">Staked</th>
              <th className="num">If it ended now</th>
            </tr>
          </thead>
          <tbody>
            {scored.map((x, i) => (
              <tr key={x.b.id} onClick={() => go(`/basket/${x.b.id}`)} style={{ cursor: "pointer" }}>
                <td className="rank">{i + 1}</td>
                <td>
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 12 }}>
                    <BasketMark basket={x.b} size={30} />
                    {x.b.name}
                  </span>
                </td>
                <td className="num">
                  <Change v={x.ret} />
                </td>
                <td className="num">{usd(x.staked, 0)}</td>
                <td className="num">{x.wins ? usd((pot * (1 - TAKE) * x.weight) / W) : "—"}</td>
              </tr>
            ))}
            {!scored.length && (
              <tr>
                <td colSpan={5} className="muted" style={{ padding: 24 }}>
                  No basket has counted stake this round yet. Stakes count from the next round.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <p className="dim" style={{ fontSize: 12, marginTop: 14 }}>
        Unofficial and live, from daily closing prices. The keeper settles on 30-minute averages after each open, and publishes its inputs.
      </p>

      <section className="stack-sm" style={{ display: "grid", gridTemplateColumns: "1.3fr 1fr", gap: 48, marginTop: 72 }}>
        <div>
          <div className="eyebrow">Your stakes</div>
          {!w.address ? (
            <button className="btn btn-white" style={{ marginTop: 20 }} onClick={openWallet}>
              Connect wallet
            </button>
          ) : !mine ? (
            <div style={{ display: "grid", gap: 10, marginTop: 16 }}>
              {[0, 1].map((i) => (
                <Shimmer key={i} w="100%" h={56} style={{ borderRadius: 12 }} />
              ))}
            </div>
          ) : !mine.length ? (
            <p className="muted" style={{ fontSize: 14, marginTop: 16 }}>
              Nothing staked yet.
            </p>
          ) : (
            mine.map((p) => {
              const b = BASKETS.find((y) => y.address?.toLowerCase() === p.basket.toLowerCase());
              return (
                <div key={String(p.id)} className="pf-row pf-stake" style={{ cursor: "default" }}>
                  <div>
                    <b style={{ fontWeight: 500 }}>{b?.name ?? p.basket.slice(0, 8)}</b>
                    <div className="dim" style={{ fontSize: 12, marginTop: 4 }}>
                      #{String(p.id)} · {p.start > L.round ? `counts from round ${p.start}` : `counting since round ${p.start}`}
                    </div>
                  </div>
                  <div className="num muted" style={{ textAlign: "right" }}>
                    {fmtShares(Number(p.sharesLeft) / 1e18)} sh
                  </div>
                  <div className="num" style={{ textAlign: "right" }}>
                    {p.usdOwed > 0n ? usd(Number(p.usdOwed) / 1e6) : "—"}
                  </div>
                  <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
                    {p.usdOwed > 0n && (
                      <button className="btn btn-lime btn-sm" disabled={busy} onClick={() => act(() => leagueClaim(p.id, setSteps))}>
                        Claim
                      </button>
                    )}
                    <button className="btn btn-line btn-sm" disabled={busy} onClick={() => act(() => leagueUnstake(p.id, setSteps))}>
                      Unstake
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
        <div className="plate plate-lit" style={{ padding: 24, alignSelf: "start" }}>
          <div className="eyebrow">Stake</div>
          <div style={{ marginTop: 16 }}>
            <Picker
              label="Basket to stake"
              value={pick}
              onChange={setPick}
              loading={ready && held === null}
              placeholder="Pick a basket you hold"
              empty={w.address ? "You hold no baskets yet" : "Connect a wallet to pick a basket"}
              options={(held ?? []).map((h) => {
                const b = BASKETS.find((y) => y.address?.toLowerCase() === h.basket.address.toLowerCase());
                return {
                  value: h.basket.address,
                  label: h.basket.name,
                  sub: `${fmtShares(Number(h.shares) / 1e18)} shares`,
                  mark: b ? <BasketMark basket={b} size={26} /> : undefined,
                };
              })}
            />
          </div>
          <div style={{ position: "relative", marginTop: 10 }}>
            <input className="field num" inputMode="decimal" value={amt} onChange={(e) => setAmt(e.target.value.replace(/[^0-9.]/g, ""))} placeholder="0.00" style={{ width: "100%", fontSize: 20 }} aria-label="Shares to stake" />
            {pickPos && (
              <button className="mono" style={{ position: "absolute", right: 14, top: 17, fontSize: 11, color: "var(--text-2)" }} onClick={() => setAmt(String(Number(pickPos.shares) / 1e18))}>
                MAX
              </button>
            )}
          </div>
          <button
            className="btn btn-white"
            style={{ width: "100%", marginTop: 16 }}
            disabled={!pick || !(parseFloat(amt) > 0) || busy}
            onClick={() => act(() => leagueStake(pick as Address, parseUnits(amt, 18), w.address!, setSteps))}
          >
            {busy ? "Check your wallet…" : `Stake for round ${L.round + 1}`}
          </button>
          <p className="dim" style={{ fontSize: 12, marginTop: 14, lineHeight: 1.5 }}>
            Your shares keep their stocks and gains. Funding is 0.02% a day while counted. Unstake any time; you give up the prize of a round in progress.
          </p>
          {steps.length > 0 && <Steps steps={steps} />}
          {err && <div className="modal-err">{err}</div>}
        </div>
      </section>
      <div style={{ height: 60 }} />
    </div>
  );
}

/** The League page's shape while the round is read: header, four figures, the table. */
function LeagueShimmer({ err }: { err: string | null }) {
  return (
    <div className="wrap" style={{ paddingTop: 40 }} aria-busy="true">
      <Shimmer w={160} h={12} />
      <h1 className="display" style={{ fontSize: 56, marginTop: 16 }}>
        The <span className="serif">League</span>
      </h1>
      <Shimmer w="min(520px, 90%)" h={18} style={{ marginTop: 18 }} />
      {err && <p className="muted" style={{ marginTop: 16 }}>{err}</p>}
      <div className="stack-sm" style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 32, marginTop: 48 }}>
        {[0, 1, 2, 3].map((i) => (
          <div key={i} style={{ display: "grid", gap: 10 }}>
            <Shimmer w={80} h={11} />
            <Shimmer w={120} h={34} />
            <Shimmer w={140} h={11} />
          </div>
        ))}
      </div>
      <div style={{ display: "grid", gap: 10, marginTop: 72 }}>
        {[0, 1, 2, 3, 4].map((i) => (
          <Shimmer key={i} w="100%" h={52} style={{ borderRadius: 12 }} />
        ))}
      </div>
    </div>
  );
}
