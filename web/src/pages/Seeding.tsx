import { useCallback, useEffect, useState } from "react";
import { CURRENT, DEPLOYMENT } from "../chains";
import { usd } from "../data";
import { Steps } from "../components/Steps";
import { SeedBar, SeededAlert } from "../components/SeedBar";
import type { Step } from "../onchain";
import { commitToSeed, completeSeed, markSeen, newlySeeded, readBasketSeeds, readInverseSeeds, refundSeed, type Seed } from "../seeding";
import { creatorFeeLabel, creatorLockedLabel, weightsLabel } from "../seedingLogic";
import { friendly, onRightChain, openWallet, useWallet } from "../wallet";

/**
 * Everything still seeding: iTokens (each needs $200) and baskets seeded by several people. The app
 * can launch with only some iTokens live: the rest show here with their bar until they fill.
 * It's the Seeding tab on Markets (`embedded`); #/seeding opens that tab.
 */
export function Seeding({ embedded = false }: { embedded?: boolean }) {
  const w = useWallet();
  const me = w.address ?? undefined;
  const [seeds, setSeeds] = useState<Seed[] | null>(null);
  const [alerts, setAlerts] = useState<Seed[]>([]);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [inv, bas] = await Promise.all([readInverseSeeds(me), readBasketSeeds(me)]);
      const all = [...inv, ...bas];
      setSeeds(all);
      setAlerts(newlySeeded(all));
    } catch (e) {
      setErr(friendly(e));
    }
  }, [me]);

  useEffect(() => {
    load();
    const t = setInterval(load, 20_000); // the bar moves as others seed
    return () => clearInterval(t);
  }, [load]);

  const inverse = seeds?.filter((s) => s.kind === "itoken") ?? [];
  const baskets = seeds?.filter((s) => s.kind === "basket") ?? [];

  return (
    <div className={embedded ? undefined : "wrap"} style={{ paddingTop: embedded ? 24 : 40 }}>
      {!embedded && (
        <h1 className="display" style={{ fontSize: 56 }}>
          <span className="serif">Seeding</span>
        </h1>
      )}
      <p className={embedded ? "muted" : "lead"} style={embedded ? { fontSize: 15, margin: 0, maxWidth: 760, lineHeight: 1.55 } : undefined}>
        New iTokens and baskets fill their seed before they trade. Everyone who seeds gets in at the same price. If a seed isn't full after 7 days, everyone is refunded in full. A basket can only hold an iToken once that iToken's seed is full.
      </p>

      {alerts.map((s) => (
        <SeededAlert
          key={`${s.kind}:${s.id}`}
          seed={s}
          onClose={() => {
            markSeen(s);
            setAlerts((a) => a.filter((x) => x !== s));
          }}
        />
      ))}
      {err && <p className="muted" style={{ color: "var(--down)" }}>{err}</p>}

      <section style={{ paddingTop: 40 }}>
        <div className="eyebrow"><span className="nocase">iTokens</span> · $200 seed each</div>
        {seeds !== null && inverse.length === 0 ? (
          <p className="muted" style={{ marginTop: 12 }}>
            No iToken is seeding on {CURRENT.name} right now.
          </p>
        ) : (
          <div className="seed-grid">
            {seeds === null ? <p className="muted">Loading…</p> : inverse.map((s) => <SeedCard key={s.id} seed={s} me={me} onDone={load} />)}
          </div>
        )}
      </section>

      <section style={{ paddingTop: 40 }}>
        <div className="eyebrow">Baskets seeded together</div>
        {seeds !== null && baskets.length === 0 ? (
          DEPLOYMENT && !DEPLOYMENT.seeder ? (
            <p className="muted" style={{ marginTop: 12 }}>
              Seeding a basket together is not open on {CURRENT.name} yet.
            </p>
          ) : (
            <p className="muted" style={{ marginTop: 12 }}>
              No basket is seeding right now. <a href="#/create">Create one</a> and seed it alone or with others.
            </p>
          )
        ) : (
          <div className="seed-grid">{baskets.map((s) => <SeedCard key={s.id} seed={s} me={me} onDone={load} />)}</div>
        )}
      </section>
    </div>
  );
}

function SeedCard({ seed, me, onDone }: { seed: Seed; me?: `0x${string}`; onDone: () => void }) {
  const w = useWallet();
  const [amount, setAmount] = useState("");
  const [steps, setSteps] = useState<Step[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  // An example seed is never live, whatever the deployment says. Its card keeps the
  // Example label and offers no Seed button.
  const live = !seed.example && !!DEPLOYMENT && !!DEPLOYMENT.dollar;
  const fee = seed.kind === "basket" ? creatorFeeLabel(seed.creatorFeeBps) : undefined;
  const locked = seed.kind === "basket" ? creatorLockedLabel(seed.creatorLockedUsd) : undefined;
  const weights = seed.kind === "basket" ? weightsLabel(seed.legs) : undefined;
  const disclosure = [weights, locked, fee].filter(Boolean);
  const left = Math.max(0, seed.targetUsd - seed.committedUsd);
  const value = parseFloat(amount) || 0;

  async function act(f: () => Promise<void>) {
    setErr(null);
    setBusy(true);
    try {
      await f();
      setAmount("");
      onDone();
    } catch (e) {
      setErr(friendly(e));
    } finally {
      setBusy(false);
    }
  }

  const needWallet = !me;
  const wrongChain = !!me && !onRightChain(w);
  return (
    <div className="seed-card">
      <div className="seed-card-head">
        <div>
          <div style={{ fontWeight: 600 }}>{seed.name}</div>
          <div className="dim mono" style={{ fontSize: 12 }}>
            {seed.symbol}
            {seed.kind === "basket" && seed.tokens ? ` · ${seed.tokens} tokens` : ""}
          </div>
        </div>
        {seed.status === "seeded" && seed.kind === "basket" && seed.basket && (
          <a className="btn btn-line btn-sm" href={`#/basket/${seed.basket.toLowerCase()}`}>
            Open
          </a>
        )}
      </div>
      <SeedBar seed={seed} />
      {disclosure.length > 0 && (
        <p className="dim" style={{ fontSize: 12, marginTop: 10, lineHeight: 1.5 }}>
          {disclosure.map((line, i) => (
            <span key={line}>
              {i > 0 ? <br /> : null}
              {line}
            </span>
          ))}
        </p>
      )}

      {seed.example ? (
        <p className="dim" style={{ fontSize: 12, marginTop: 12 }}>
          Example on the {CURRENT.name} preview. Seeding opens when the contracts go live.
        </p>
      ) : !live ? (
        <p className="dim" style={{ fontSize: 12, marginTop: 12 }}>
          Seeding is not open on {CURRENT.name} yet.
        </p>
      ) : seed.status === "seeding" ? (
        <div className="seed-act">
          <input
            className="field num"
            inputMode="decimal"
            placeholder={`$1 to ${usd(left, 0)}`}
            value={amount}
            onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))}
            aria-label={`Seed ${seed.symbol} in dollars`}
          />
          {needWallet ? (
            <button className="btn btn-white btn-sm" onClick={openWallet}>
              Connect
            </button>
          ) : (
            <button className="btn btn-lime btn-sm" disabled={busy || wrongChain || value < 1} onClick={() => act(() => commitToSeed(seed, value, me!, setSteps))}>
              Seed
            </button>
          )}
        </div>
      ) : seed.status === "ready" ? (
        <div className="seed-act">
          <span className="muted" style={{ fontSize: 13, flex: 1 }}>
            The target is met. Anyone can finish it.
          </span>
          <button className="btn btn-lime btn-sm" disabled={busy || needWallet || wrongChain} onClick={() => act(() => completeSeed(seed, setSteps, me))}>
            {seed.kind === "itoken" ? "Open for trading" : "Create basket"}
          </button>
        </div>
      ) : seed.status === "refunding" && seed.mineUsd > 0 ? (
        <div className="seed-act">
          <button className="btn btn-line btn-sm" disabled={busy || wrongChain} onClick={() => act(() => refundSeed(seed, setSteps))}>
            Refund {usd(seed.mineUsd, 2)}
          </button>
        </div>
      ) : null}
      {steps.length > 0 && <Steps steps={steps} />}
      {err && (
        <p style={{ color: "var(--down)", fontSize: 12, marginTop: 8 }}>
          {err}
        </p>
      )}
    </div>
  );
}
