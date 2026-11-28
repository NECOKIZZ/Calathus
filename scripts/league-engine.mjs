// The Funding League's scoring (spec §4.4), the open-source engine the keeper runs and anyone can rerun
// from a round's published inputs. Pure: no chain access.
//
//   score({ baskets: [{ id, stakedUsd, ret, roundsOld, leveraged? }], potUsd, takeBps = 1000 })
//   -> { void: reason } or { prizes: { id: usd }, take, m, winners: [...] }
//
// 1. Eligible: staked value at the round's start >= max($500, 1% of all staked value), at least one
//    full round old, no leveraged funds.
// 2. D = best return - this basket's return.
// 3. With n eligible baskets, k = n // 2 + 1 and m = the k-th smallest D; a basket wins if D < m
//    (boundary ties lose).
// 4. Accuracy a = (1 / (1 + D/m))^6: the best basket has a = 1.
// 5. The pot after the take is split across winners by staked value x accuracy.
// 6. Void if fewer than 4 eligible baskets or every return is equal (the contract also voids on a
//    paused token, a stale price, or a missed settlement).

export const MIN_STAKE_USD = 500;
export const MIN_STAKE_SHARE = 0.01;
export const MIN_BASKETS = 4;
export const EXPONENT = 6;

export function eligibleBaskets(baskets) {
  const total = baskets.reduce((s, b) => s + b.stakedUsd, 0);
  const floor = Math.max(MIN_STAKE_USD, MIN_STAKE_SHARE * total);
  return baskets.filter((b) => b.stakedUsd >= floor && (b.roundsOld ?? 1) >= 1 && !b.leveraged);
}

/** Scores a round. Prizes are in the pot's units, integers if the pot is (any rounding goes to the top basket). */
export function score({ baskets, potUsd, takeBps = 1000 }) {
  const el = eligibleBaskets(baskets);
  if (el.length < MIN_BASKETS) return { void: `only ${el.length} eligible baskets (need ${MIN_BASKETS})` };
  const best = Math.max(...el.map((b) => b.ret));
  const D = new Map(el.map((b) => [b.id, best - b.ret]));
  const sorted = [...D.values()].sort((a, b) => a - b);
  const k = Math.floor(el.length / 2) + 1;
  const m = sorted[k - 1];
  if (!(m > 0)) return { void: "every return is equal at the cut-off" };
  const winners = el
    .filter((b) => D.get(b.id) < m)
    .map((b) => {
      const a = Math.pow(1 / (1 + D.get(b.id) / m), EXPONENT);
      return { id: b.id, D: D.get(b.id), accuracy: a, weight: b.stakedUsd * a };
    });
  const integer = typeof potUsd === "bigint";
  const pot = integer ? potUsd : potUsd;
  const take = integer ? (pot * BigInt(takeBps)) / 10_000n : (pot * takeBps) / 10_000;
  const after = pot - take;
  const totalW = winners.reduce((s, w) => s + w.weight, 0);
  const prizes = {};
  if (integer) {
    // weights to integers with 1e9 precision, then exact integer shares; the remainder to the top basket
    const W = winners.map((w) => BigInt(Math.round((w.weight / totalW) * 1e9)));
    const sumW = W.reduce((s, x) => s + x, 0n);
    let paid = 0n;
    winners.forEach((w, i) => {
      prizes[w.id] = (after * W[i]) / sumW;
      paid += prizes[w.id];
    });
    const top = winners.reduce((a, b) => (b.weight > a.weight ? b : a));
    prizes[top.id] += after - paid;
  } else {
    for (const w of winners) prizes[w.id] = (after * w.weight) / totalW;
  }
  return { prizes, take, m, k, winners };
}
