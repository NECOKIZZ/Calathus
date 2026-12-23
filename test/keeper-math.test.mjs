import { test } from "node:test";
import assert from "node:assert/strict";
import { planRebalance, sharesForBuy, seedFor, usdOf } from "../scripts/lib/keeper-math.mjs";

const e18 = 10n ** 18n;

// NVDA 40%, MSFT 30%, AMD 30%, seeded with $1,000, then NVDA doubles (the Rebalance.t.sol case)
const basket = () => [
  { decimals: 18, px: 400n * e18, held: 2n * e18, weightBps: 4000 },
  { decimals: 8, px: 500n * e18, held: 60_000_000n, weightBps: 3000 },
  { decimals: 18, px: 150n * e18, held: 2n * e18, weightBps: 3000 },
];

test("sells the overweight holding, buys the most underweight, within the discount", () => {
  const p = planRebalance(basket(), { discountBps: 50 });
  assert.equal(p.sell, 0);
  assert.ok(p.buy === 1 || p.buy === 2);
  const floor = (p.outUsd * 9950n + 9999n) / 10000n;
  assert.ok(p.inUsd >= floor, "pays at least the contract's floor");
  assert.ok(p.inUsd < p.outUsd, "the keeper's pay is the discount");
});

test("never crosses a target", () => {
  const h = basket();
  const p = planRebalance(h, { discountBps: 50 });
  const values = h.map((x) => usdOf(x.held, x.px, x.decimals));
  const total = values.reduce((a, b) => a + b, 0n);
  const after = total - p.outUsd + p.inUsd;
  assert.ok((values[p.sell] - p.outUsd) * 10000n >= BigInt(h[p.sell].weightBps) * after);
  assert.ok((values[p.buy] + p.inUsd) * 10000n <= BigInt(h[p.buy].weightBps) * after);
});

test("does nothing inside the band", () => {
  const h = basket();
  h[0].px = 210n * e18; // NVDA +5% on $200: 41%
  assert.equal(planRebalance(h, { discountBps: 50 }), null);
});

test("repeated trades converge on the weights", () => {
  const h = basket();
  for (let i = 0; i < 20; i++) {
    const p = planRebalance(h, { discountBps: 50 });
    if (!p) break;
    h[p.sell].held -= p.sellAmount;
    h[p.buy].held += p.buyAmount;
  }
  assert.equal(planRebalance(h, { discountBps: 50 }), null);
  const values = h.map((x) => usdOf(x.held, x.px, x.decimals));
  const total = values.reduce((a, b) => a + b, 0n);
  for (let i = 0; i < h.length; i++) {
    const w = Number((values[i] * 10000n) / total);
    assert.ok(Math.abs(w - h[i].weightBps) <= 200, `holding ${i} at ${w} bps`);
  }
});

test("buy shares: the money's worth at NAV, less the discount", () => {
  // $99.50 net, NAV $1,000 over 100 shares, 0.5% discount
  const s = sharesForBuy({ netUsd: 995n * e18 / 10n, navUsd: 1000n * e18, supply: 100n * e18, discountBps: 50 });
  const worth = (s * 1000n * e18) / (100n * e18);
  assert.ok(worth >= (995n * e18 / 10n) * 9950n / 10000n);
  assert.ok(worth <= 995n * e18 / 10n);
});

test("seed amounts follow the declared weights", () => {
  const legs = [
    { decimals: 18, px: 200n * e18, weightBps: 4000 },
    { decimals: 8, px: 500n * e18, weightBps: 3000 },
    { decimals: 18, px: 150n * e18, weightBps: 3000 },
  ];
  const a = seedFor({ netUsd: 99n * e18, discountBps: 50, legs });
  const worth = a.reduce((s, x, i) => s + usdOf(x, legs[i].px, legs[i].decimals), 0n);
  assert.ok(worth >= (99n * e18 * 9950n) / 10000n);
});

test("sells settled cash (weight 0) even when it is small", () => {
  // NVDA 50% target at 48.5%, MSFT 50% at 50%, $1.50 of USDC cash at weight 0
  const h = [
    { decimals: 18, px: 10n ** 18n * 200n, held: 10n ** 18n * 4850n / 10000n * 100n / 200n, weightBps: 5000 },
    { decimals: 18, px: 10n ** 18n * 500n, held: 10n ** 18n * 5000n / 10000n * 100n / 500n, weightBps: 5000 },
    { decimals: 6, px: 10n ** 18n, held: 1_500_000n, weightBps: 0 },
  ];
  const p = planRebalance(h, { discountBps: 50, bandBps: 100n });
  assert.ok(p, "a trade");
  assert.equal(p.sell, 2, "the cash is sold");
  assert.equal(p.buy, 0, "for the underweight stock");
});
