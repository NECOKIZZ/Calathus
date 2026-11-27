import { BASKETS, weekReturn } from "./data";

export const FUNDING_PER_DAY = 0.0002; // 0.02% a day on staked shares
const TAKE = 0.1;

/** A round runs Monday US open → next Monday US open (14:30 UTC in winter). */
export function round(now = new Date()) {
  const end = new Date(now);
  end.setUTCDate(now.getUTCDate() + ((8 - now.getUTCDay()) % 7 || 7));
  end.setUTCHours(14, 30, 0, 0);
  const start = new Date(end.getTime() - 7 * 86_400_000);
  const week = Math.ceil((start.getTime() - Date.UTC(start.getUTCFullYear(), 0, 1)) / 86_400_000 / 7) + 1;
  const elapsed = Math.min(1, Math.max(0, (now.getTime() - start.getTime()) / (end.getTime() - start.getTime())));
  const left = end.getTime() - now.getTime();
  const staked = BASKETS.reduce((s, b) => s + b.staked, 0);
  return {
    start,
    end,
    week,
    elapsed,
    staked,
    pot: staked * FUNDING_PER_DAY * 7 * elapsed,
    endsIn: `${Math.floor(left / 86_400_000)}d ${Math.floor((left % 86_400_000) / 3_600_000)}h`,
  };
}

/** Spec scoring: the top half wins; the pot is split by staked value × accuracy, so first takes most. */
export function standings(pot: number) {
  const rows = BASKETS.map((b) => ({ b, r: weekReturn(b) })).sort((x, y) => y.r - x.r);
  const best = rows[0].r;
  const k = Math.floor(rows.length / 2) + 1;
  const D = rows.map((x) => best - x.r);
  const m = [...D].sort((a, b) => a - b)[k - 1] || 1e-9;
  const scored = rows.map((x, i) => {
    const wins = D[i] < m;
    const a = wins ? Math.pow(1 / (1 + D[i] / m), 6) : 0;
    return { ...x, rank: i + 1, wins, weight: x.b.staked * a };
  });
  const W = scored.reduce((s, x) => s + x.weight, 0) || 1;
  return scored.map((x) => ({ ...x, prize: (pot * (1 - TAKE) * x.weight) / W }));
}
