import { CheckCircle2 } from "lucide-react";
import { usd } from "../data";
import type { Seed } from "../seeding";

const STATUS_LABEL: Record<Seed["status"], string> = {
  seeding: "Seeding",
  ready: "Target reached",
  seeded: "Fully seeded",
  refunding: "Refunds open",
};

function timeLeft(deadline: number, now: number): string {
  if (deadline === 0) return "7 days from the first seed";
  const s = deadline - now;
  if (s <= 0) return "Window closed";
  const d = Math.floor(s / 86_400);
  const h = Math.floor((s % 86_400) / 3_600);
  return d > 0 ? `${d}d ${h}h left` : `${h}h ${Math.floor((s % 3_600) / 60)}m left`;
}

/**
 * The seeding bar: money committed against the target, seeders, time left of the 7-day window, and
 * the seed's state. Once the seed fills it turns into the "fully seeded" state, and a seeder sees
 * that their part is done.
 */
export function SeedBar({ seed, now = Math.floor(Date.now() / 1000) }: { seed: Seed; now?: number }) {
  const pctDone = seed.targetUsd > 0 ? Math.min(100, (seed.committedUsd / seed.targetUsd) * 100) : 0;
  const done = seed.status === "seeded";
  return (
    <div className={`seedbar ${seed.status}`}>
      <div className="seedbar-top">
        <span className={`seed-chip ${seed.status}`}>
          {done && <CheckCircle2 size={12} strokeWidth={2.2} />} {seed.example ? `Example · ${STATUS_LABEL[seed.status]}` : STATUS_LABEL[seed.status]}
        </span>
        <span className="num" style={{ fontSize: 13 }}>
          {usd(seed.committedUsd, 0)} <span className="dim">of {usd(seed.targetUsd, 0)}</span>
        </span>
      </div>
      <div
        className="seedbar-track"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={seed.targetUsd}
        aria-valuenow={seed.committedUsd}
        aria-label={`${seed.symbol} seed: ${usd(seed.committedUsd, 0)} of ${usd(seed.targetUsd, 0)}`}
      >
        <div className="seedbar-fill" style={{ width: `${pctDone}%` }} />
      </div>
      <div className="seedbar-meta dim">
        <span>
          {seed.seeders} {seed.seeders === 1 ? "seeder" : "seeders"}
        </span>
        <span>{done ? "Live" : timeLeft(seed.deadline, now)}</span>
      </div>
      {seed.mineUsd > 0 && (
        <div className="seedbar-mine">
          {done
            ? `Your ${usd(seed.mineUsd, 2)} seed is complete. You hold ${seed.symbol}.`
            : seed.status === "refunding"
              ? `Your ${usd(seed.mineUsd, 2)} can be refunded in full.`
              : `You seeded ${usd(seed.mineUsd, 2)}.`}
        </div>
      )}
    </div>
  );
}

/** The alert a seeder sees once a seed they put money into has filled. */
export function SeededAlert({ seed, onClose }: { seed: Seed; onClose: () => void }) {
  return (
    <div className="seeded-alert" role="status" aria-live="polite">
      <CheckCircle2 size={18} strokeWidth={2.2} />
      <div style={{ flex: 1 }}>
        <b>{seed.symbol} is fully seeded.</b>{" "}
        <span className="muted">
          Your {usd(seed.mineUsd, 2)} went in at the same price as everyone's, and {seed.kind === "itoken" ? "it" : "the basket"} is now open for trading.
        </span>
      </div>
      <button className="btn btn-text btn-sm" onClick={onClose}>
        Got it
      </button>
    </div>
  );
}
