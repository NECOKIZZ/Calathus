import { test } from "node:test";
import assert from "node:assert/strict";
import { snapshotsFrom } from "../scripts/testnet-keeper.mjs";

const answer = [{ universe: [{ name: "xyz:TSLA" }, { name: "xyz:NVDA" }] }, [{ oraclePx: "380.96" }, { oraclePx: "212.87" }]];

test("pushes each stock's perp oracle price in 6 decimals with a 5 bp book", () => {
  const s = snapshotsFrom(answer, { TSLA: { coin: "xyz:TSLA", spotIndex: 650001 }, NVDA: { coin: "xyz:NVDA", spotIndex: 650002 } });
  assert.deepEqual(s.idx, [650001, 650002]);
  assert.deepEqual(s.px, [380960000n, 212870000n]);
  assert.deepEqual(s.bid, [380769520n, 212763565n]);
  assert.deepEqual(s.ask, [381150480n, 212976435n]);
});

test("a stock without an oracle price stops the push", () => {
  assert.throws(() => snapshotsFrom(answer, { AAPL: { coin: "xyz:AAPL", spotIndex: 650009 } }), /no oracle price for xyz:AAPL/);
});
