import { poll } from "../rpc";
import { useCallback, useEffect, useState } from "react";
import { ArrowUpRight } from "lucide-react";
import { StockLogo, Shimmer } from "../components/shared";
import { BasketToken } from "../components/BasketToken";
import { WeightBar } from "../components/WeightBar";
import { CURRENT, DEPLOYMENT } from "../chains";
import { usd } from "../data";
import { Steps } from "../components/Steps";
import { SeedBar, SeededAlert } from "../components/SeedBar";
import type { Step } from "../onchain";
import {
  commitToSeed,
  completeSeed,
  markSeen,
  newlySeeded,
  readBasketSeeds,
  readInverseSeeds,
  refundSeed,
  type Seed,
} from "../seeding";
import {
  creatorFeeLabel,
  creatorLockedLabel,
  weightsLabel,
} from "../seedingLogic";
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
      const [inv, bas] = await Promise.all([
        readInverseSeeds(me),
        readBasketSeeds(me),
      ]);
      const all = [...inv, ...bas];
      setSeeds(all);
      setAlerts(newlySeeded(all));
    } catch (e) {
      setErr(friendly(e));
    }
  }, [me]);

  useEffect(() => {
    load();
    const t = poll(load, 30_000); // the bar moves as others seed
    return () => clearInterval(t);
  }, [load]);

  const inverse = seeds?.filter((s) => s.kind === "itoken") ?? [];
  const baskets = seeds?.filter((s) => s.kind === "basket") ?? [];

  return (
    <div
      className={embedded ? undefined : "wrap"}
      style={{ paddingTop: embedded ? 24 : 40 }}
    >
      {!embedded && (
        <h1 className="display" style={{ fontSize: 56 }}>
          <span className="serif">Seeding</span>
        </h1>
      )}
      <p
        className={embedded ? "muted" : "lead"}
        style={
          embedded
            ? { fontSize: 15, margin: 0, maxWidth: 760, lineHeight: 1.55 }
            : undefined
        }
      >
        New iTokens and baskets fill their seed before they trade. Everyone who
        seeds gets in at the same price. If a seed isn't full after 7 days,
        everyone is refunded in full. A basket can only hold an iToken once that
        iToken's seed is full.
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
      {err && (
        <p className="muted" style={{ color: "var(--down)" }}>
          {err}
        </p>
      )}

      <section style={{ paddingTop: 40 }}>
        <div className="eyebrow">
          <span className="nocase">iTokens</span> · $200 seed each
        </div>
        {seeds !== null && inverse.length === 0 ? (
          <p className="muted" style={{ marginTop: 12 }}>
            No iToken is seeding on {CURRENT.name} right now.
          </p>
        ) : (
          <div className="seed-grid">
            {seeds === null ? (
              [0, 1, 2].map((i) => <Shimmer key={i} w="100%" h={180} style={{ borderRadius: 16 }} />)
            ) : (
              inverse.map((s) => (
                <SeedCard key={s.id} seed={s} me={me} onDone={load} />
              ))
            )}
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
              No basket is seeding right now. <a href="#/create">Create one</a>{" "}
              and seed it alone or with others.
            </p>
          )
        ) : (
          <div className="seed-grid">
            {baskets.map((s) => (
              <SeedCard key={s.id} seed={s} me={me} onDone={load} />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

/** A seed's mark: the stock's logo for an iToken (with its −1× tag), the basket's token for a basket. */
export function SeedMark({ seed, size = 40 }: { seed: Seed; size?: number }) {
  if (seed.kind === "itoken") {
    const t = seed.symbol.replace(/^i/, "");
    return (
      <span className="seed-mark-i" style={{ width: size, height: size }}>
        <StockLogo t={t} size={size - 6} />
        <span className="x-tag">−1×</span>
      </span>
    );
  }
  const parts = (seed.legs ?? []).map((l) => ({
    t: l.symbol.replace(/c$/, ""),
    w: l.weightBps / 100,
  }));
  return (
    <BasketToken
      symbol={seed.symbol}
      parts={parts.length ? parts : [{ t: seed.symbol, w: 1 }]}
      size={size}
    />
  );
}

/** Where a seed lives: an iToken's seed on its page (the iToken side of its stock), a basket's on its own. */
export const seedHref = (seed: Seed) =>
  seed.kind === "itoken" ? `#/stock/${seed.symbol}` : `#/seed/${seed.id}`;

function SeedCard({
  seed,
  me,
  onDone,
}: {
  seed: Seed;
  me?: `0x${string}`;
  onDone: () => void;
}) {
  const fee =
    seed.kind === "basket" ? creatorFeeLabel(seed.creatorFeeBps) : undefined;
  const locked =
    seed.kind === "basket"
      ? creatorLockedLabel(seed.creatorLockedUsd)
      : undefined;
  const weights = seed.kind === "basket" ? weightsLabel(seed.legs) : undefined;
  const disclosure = [weights, locked, fee].filter(Boolean);
  return (
    <div className="seed-card">
      <a className="seed-card-head seed-link" href={seedHref(seed)}>
        <SeedMark seed={seed} />
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ fontWeight: 600 }}>
            {seed.kind === "itoken" ? seed.symbol : seed.name}
          </div>
          <div className="dim" style={{ fontSize: 12 }}>
            {seed.kind === "itoken"
              ? seed.name
              : `${seed.symbol}${seed.tokens ? ` · ${seed.tokens} holdings` : ""}`}
          </div>
        </div>
        <ArrowUpRight size={16} className="dim" />
      </a>
      <SeedBar seed={seed} />
      {disclosure.length > 0 && (
        <p
          className="dim"
          style={{ fontSize: 12, marginTop: 10, lineHeight: 1.5 }}
        >
          {disclosure.map((line, i) => (
            <span key={line}>
              {i > 0 ? <br /> : null}
              {line}
            </span>
          ))}
        </p>
      )}
      <SeedActions seed={seed} me={me} onDone={onDone} />
    </div>
  );
}

/** Seed, finish or refund: the buttons under a seed's bar, on its card and on its page. */
export function SeedActions({
  seed,
  me,
  onDone,
}: {
  seed: Seed;
  me?: `0x${string}`;
  onDone: () => void;
}) {
  const w = useWallet();
  const [amount, setAmount] = useState("");
  const [steps, setSteps] = useState<Step[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  // An example seed is never live, whatever the deployment says. It keeps the Example label and
  // offers no Seed button.
  const live = !seed.example && !!DEPLOYMENT && !!DEPLOYMENT.dollar;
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
    <>
      {seed.example ? (
        <p className="dim" style={{ fontSize: 12, marginTop: 12 }}>
          Example on the {CURRENT.name} preview. Seeding opens when the
          contracts go live.
        </p>
      ) : !live ? (
        <p className="dim" style={{ fontSize: 12, marginTop: 12 }}>
          Seeding is not open on {CURRENT.name} yet.
        </p>
      ) : seed.status === "seeding" ? (
        <>
          <div className="seed-act">
            <input
              className="field num"
              inputMode="decimal"
              placeholder={`Amount in ${DEPLOYMENT?.dollar?.symbol ?? CURRENT.dollar}`}
              value={amount}
              onChange={(e) =>
                setAmount(e.target.value.replace(/[^0-9.]/g, ""))
              }
              aria-label={`Seed ${seed.symbol} in dollars`}
            />
            {needWallet ? (
              <button className="btn btn-white btn-sm" onClick={openWallet}>
                Connect
              </button>
            ) : (
              <button
                className="btn btn-lime btn-sm"
                disabled={busy || wrongChain || value < 1}
                onClick={() =>
                  act(() => commitToSeed(seed, value, me!, setSteps))
                }
              >
                Seed
              </button>
            )}
          </div>
          {seed.kind === "itoken" && (
            <p className="dim seed-hint">
              {usd(left, 0)} left to fill, from $1. Going over is fine: every
              dollar in the seed gets shares at $1, less the 1% seed fee.
            </p>
          )}
        </>
      ) : seed.status === "ready" ? (
        <div className="seed-act">
          <span className="muted" style={{ fontSize: 13, flex: 1 }}>
            The target is met. Anyone can finish it.
          </span>
          <button
            className="btn btn-lime btn-sm"
            disabled={busy || needWallet || wrongChain}
            onClick={() => act(() => completeSeed(seed, setSteps, me))}
          >
            {seed.kind === "itoken" ? "Open for trading" : "Create basket"}
          </button>
        </div>
      ) : seed.status === "refunding" && seed.mineUsd > 0 ? (
        <div className="seed-act">
          <button
            className="btn btn-line btn-sm"
            disabled={busy || wrongChain}
            onClick={() => act(() => refundSeed(seed, setSteps))}
          >
            Refund {usd(seed.mineUsd, 2)}
          </button>
        </div>
      ) : seed.status === "seeded" && seed.kind === "basket" && seed.basket ? (
        <div className="seed-act">
          <a
            className="btn btn-line btn-sm"
            href={`#/basket/${seed.basket.toLowerCase()}`}
          >
            Open the basket
          </a>
        </div>
      ) : null}
      {steps.length > 0 && <Steps steps={steps} />}
      {err && (
        <p style={{ color: "var(--down)", fontSize: 12, marginTop: 8 }}>
          {err}
        </p>
      )}
    </>
  );
}

/** A basket that is still collecting its seed, on a page of its own (#/seed/<round>), laid out like a
 *  basket's page: the token, its holdings and weights, the seed's bar and the way to join. */
export function SeedPage({ id }: { id: string }) {
  const w = useWallet();
  const me = w.address ?? undefined;
  const [seed, setSeed] = useState<Seed | null | undefined>(undefined);
  const load = useCallback(async () => {
    const all = await readBasketSeeds(me).catch(() => []);
    setSeed(all.find((s) => s.id === id) ?? null);
  }, [me, id]);
  useEffect(() => {
    load();
    const t = poll(load, 30_000);
    return () => clearInterval(t);
  }, [load]);

  if (seed === undefined)
    return (
      <div className="wrap tok" style={{ display: "grid", gap: 20 }}>
        <Shimmer w={160} h={14} />
        <Shimmer w="50%" h={44} />
        <Shimmer w="100%" h={200} style={{ borderRadius: 16 }} />
      </div>
    );
  if (seed === null)
    return (
      <div className="wrap tok">
        <h1 className="display tok-title">No such seed</h1>
        <p className="muted">
          It may have filled or been refunded. See what's seeding in{" "}
          <a href="#/markets/seeding">Markets</a>.
        </p>
      </div>
    );
  const legs = (seed.legs ?? []).map((l) => ({
    t: l.symbol.replace(/c$/, ""),
    w: l.weightBps / 100,
  }));
  const fee = creatorFeeLabel(seed.creatorFeeBps);
  const locked = creatorLockedLabel(seed.creatorLockedUsd);
  return (
    <div className="wrap tok">
      <div className="tok-crumb mono dim">
        <a href="#/markets/seeding">MARKETS</a> <span>/</span>{" "}
        <a href="#/markets/seeding">SEEDING</a> <span>/</span>{" "}
        <span className="muted">{seed.symbol}</span>
      </div>
      <div className="tok-grid">
        <div className="tok-main">
          <header className="tok-head">
            <SeedMark seed={seed} size={72} />
            <div style={{ minWidth: 0 }}>
              <h1 className="display tok-title">
                {seed.name}{" "}
                <span
                  className="dim"
                  style={{
                    fontFamily: "var(--f-text)",
                    fontSize: 20,
                    letterSpacing: 0,
                  }}
                >
                  {seed.symbol}
                </span>
              </h1>
              <div className="tok-sub">
                Seeding together · {legs.length} holdings · {CURRENT.name}
              </div>
            </div>
          </header>
          <div className="tok-meta">
            <span className="dim">
              {seed.example
                ? "Example seed: no contract on the preview"
                : `Seed round ${seed.id}`}
            </span>
            {seed.creator && (
              <span className="dim mono">
                by {seed.creator.slice(0, 6)}…{seed.creator.slice(-4)}
              </span>
            )}
          </div>
          {legs.length > 0 && <WeightBar parts={legs} />}
          <p className="muted tok-explain">
            This basket opens once its seed is full. Everyone who seeds gets in
            at the same price, and if it isn't full in 7 days, everyone is
            refunded in full.
          </p>
          <div className="facts">
            {[fee, locked].filter(Boolean).map((line) => (
              <div key={line} className="fact">
                <div className="fact-s" style={{ marginTop: 0 }}>
                  {line}
                </div>
              </div>
            ))}
          </div>
        </div>
        <aside className="tok-side">
          <div className="plate plate-lit" style={{ padding: 22 }}>
            <SeedBar seed={seed} />
            <SeedActions seed={seed} me={me} onDone={load} />
          </div>
        </aside>
      </div>
    </div>
  );
}
