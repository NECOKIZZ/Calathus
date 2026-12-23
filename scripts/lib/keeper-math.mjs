// Pure sizing for the Balanced-basket rebalancer and the Elysium fill desk keepers. Every amount is a
// BigInt; USD values have 18 decimals, like the price adapter. Kept free of chain calls so it's tested
// on its own (test/keeper-math.test.mjs) and the contracts stay the judge of every trade.

const BPS = 10_000n;

/** USD value (18 decimals) of `amount` raw units at `px` (USD per whole token, 18 decimals). */
export const usdOf = (amount, px, decimals) => (amount * px) / 10n ** BigInt(decimals);
/** Raw units worth `usd` at `px`, rounded down. */
export const unitsFor = (usd, px, decimals) => (usd * 10n ** BigInt(decimals)) / px;

/**
 * One trade toward a Balanced basket's weights, or null when it's inside its band.
 * Sells the most overweight holding and buys the most underweight one, sized to the smaller of the
 * two gaps (less `slackBps` of it), so neither crosses its target: BasketRebalancer.check refuses that.
 * The keeper's pay is the rebalancer's discount: it puts in `inUsd`, a little under `outUsd`.
 *
 * @param h array of { decimals, px, held, weightBps }
 * @returns { sell, buy, sellAmount, buyAmount, outUsd, inUsd } or null
 */
export function planRebalance(h, { bandBps = 200n, discountBps, slackBps = 100n, marginBps = 5n }) {
  const values = h.map((x) => usdOf(x.held, x.px, x.decimals));
  const total = values.reduce((a, b) => a + b, 0n);
  if (total === 0n) return null;
  let sell = -1, buy = -1, over = 0n, under = 0n;
  h.forEach((x, i) => {
    const target = (total * BigInt(x.weightBps)) / BPS;
    const band = (total * bandBps) / BPS;
    // settled cash has a weight of 0 and is sold whatever its size, as the rebalancer allows
    const outOfBand = x.weightBps === 0 ? values[i] > 0n : values[i] > target + band;
    if (outOfBand && values[i] - target > over) [sell, over] = [i, values[i] - target];
    if (values[i] + band < target && target - values[i] > under) [buy, under] = [i, target - values[i]];
  });
  if (sell < 0 || buy < 0) return null;
  // Taking the smaller gap keeps both on their side of target; the slack absorbs the discount
  // shifting the new total and the rounding of whole units.
  const gap = over < under ? over : under;
  const outUsd = (gap * (BPS - slackBps)) / BPS;
  const sellAmount = unitsFor(outUsd, h[sell].px, h[sell].decimals);
  if (sellAmount === 0n) return null;
  const out = usdOf(sellAmount, h[sell].px, h[sell].decimals);
  // pay in just over the floor the contract enforces
  const floor = (out * (BPS - BigInt(discountBps)) + BPS - 1n) / BPS;
  const inTarget = (floor * (BPS + marginBps)) / BPS;
  let buyAmount = unitsFor(inTarget, h[buy].px, h[buy].decimals);
  while (usdOf(buyAmount, h[buy].px, h[buy].decimals) < floor) buyAmount += 1n;
  return { sell, buy, sellAmount, buyAmount, outUsd: out, inUsd: usdOf(buyAmount, h[buy].px, h[buy].decimals) };
}

/**
 * Shares to deliver for a buy on the fill desk: what the buyer's money is worth, less the desk's
 * discount (plus a small margin so prices moving between read and fill don't make it revert),
 * at the basket's NAV per share. `navUsd` is the basket's total value; `supply` its share supply.
 */
export function sharesForBuy({ netUsd, navUsd, supply, discountBps, marginBps = 5n }) {
  if (navUsd === 0n || supply === 0n) return 0n;
  const want = (netUsd * (BPS - BigInt(discountBps) + marginBps)) / BPS;
  // previewMint rounds each leg up, so the stocks delivered are worth at least shares × NAV/share
  return (want * supply) / navUsd;
}

/** Seed amounts for a seed order: the money's worth, less the discount, split at the declared weights. */
export function seedFor({ netUsd, discountBps, marginBps = 5n, legs }) {
  const want = (netUsd * (BPS - BigInt(discountBps) + marginBps)) / BPS;
  return legs.map((l) => unitsFor((want * BigInt(l.weightBps)) / BPS, l.px, l.decimals) + 1n);
}
