// Unit tests for the pure basket-buy rules. Node strips the types from zapLogic.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { unpricedLegs, waitingMinShares } from "../src/zapLogic.ts";

const E18 = 10n ** 18n;

test("waiting buy minimum counts the i token leg at its own NAV", () => {
  // A basket worth $100 a share: $70 of stocks and $30 of iTSLA. 10 shares out.
  // Valuing only the stocks ($70) would ask for 1/0.7 too many shares and every fill would revert.
  const legValuesWad = [700n * E18, 300n * E18];
  const min = waitingMinShares({ usdIn: 100_000_000n, dollarDecimals: 6, routerFeeBps: 25, creatorFeeBps: 25, supply: 10n * E18, legValuesWad, slippageBps: 100 });
  // $100 less 0.5% fees = $99.50 at $100 a share = 0.995 shares, less 2% = 0.9751
  assert.equal(min, 975_100_000_000_000_000n);
  const stocksOnly = waitingMinShares({ usdIn: 100_000_000n, dollarDecimals: 6, routerFeeBps: 25, creatorFeeBps: 25, supply: 10n * E18, legValuesWad: [700n * E18], slippageBps: 100 });
  assert.ok(stocksOnly > E18, "the old stocks-only value asks for more than the dollars can buy");
});

test("waiting buy minimum is 0 when the basket has no value or supply", () => {
  assert.equal(waitingMinShares({ usdIn: 1n, dollarDecimals: 6, routerFeeBps: 25, creatorFeeBps: 0, supply: 0n, legValuesWad: [E18], slippageBps: 100 }), 0n);
  assert.equal(waitingMinShares({ usdIn: 1n, dollarDecimals: 6, routerFeeBps: 25, creatorFeeBps: 0, supply: E18, legValuesWad: [0n], slippageBps: 100 }), 0n);
});

test("a stock with no usable price is flagged; an i token settling a transfer is not", () => {
  const inv = new Set(["0xi"]);
  const tokens = ["0xa", "0xi", "0xb", "0xj"];
  const prices = [
    { px: 5n, ok: true },
    { px: 7n, ok: false }, // i token settling: NAV estimate, still usable for the minimum
    { px: 0n, ok: false }, // stock with no market yet in the fallback adapter
    { px: 3n, ok: false }, // a stock whose price is stale
  ];
  assert.deepEqual(unpricedLegs(tokens, prices, (t) => inv.has(t)), ["0xb", "0xj"]);
  assert.deepEqual(unpricedLegs(["0xi"], [{ px: 0n, ok: false }], (t) => inv.has(t)), ["0xi"]);
});
