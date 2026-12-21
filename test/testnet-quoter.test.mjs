import { test } from "node:test";
import assert from "node:assert/strict";
import { perpPx, quotesFrom } from "../scripts/testnet-quoter.mjs";

test("perp prices keep 5 significant figures and 6 - szDecimals decimals", () => {
  assert.equal(perpPx(380.96 * 0.999, 3), "380.58");
  assert.equal(perpPx(28180.123, 3), "28180");
  assert.equal(perpPx(1.234567, 3), "1.235");
});

test("one bid and ask per market around the oracle", () => {
  const answer = [{ universe: [{ name: "xyz:TSLA" }] }, [{ oraclePx: "400", markPx: "400" }]];
  const o = quotesFrom(answer, [{ coin: "xyz:TSLA", perpAssetId: 750001, perpSzDecimals: 3 }], { sizeUsd: 500, halfSpreadBps: 10 });
  assert.deepEqual(o, [
    { a: 750001, b: true, p: "399.6", s: "1.25", r: false, t: { limit: { tif: "Gtc" } } },
    { a: 750001, b: false, p: "400.4", s: "1.25", r: false, t: { limit: { tif: "Gtc" } } },
  ]);
});

test("a mark far from the oracle pulls each side to within the band", () => {
  const answer = [{ universe: [{ name: "xyz:TSLA" }] }, [{ oraclePx: "380", markPx: "170" }]];
  const [bid, ask] = quotesFrom(answer, [{ coin: "xyz:TSLA", perpAssetId: 750001, perpSzDecimals: 3 }], { sizeUsd: 150, halfSpreadBps: 10, bandBps: 400 });
  assert.equal(bid.p, "176.8"); // 4% above the mark, not 380
  assert.equal(ask.p, "380.38"); // asks above the mark are allowed
});
