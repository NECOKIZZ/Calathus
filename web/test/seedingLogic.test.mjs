// Unit tests for the pure seeding rules. Run with `npm test` in web/.
// Node strips the types from seedingLogic.ts, which has no browser imports.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assertSeedable,
  bpsPercent,
  commitmentKey,
  creatorFeeLabel,
  creatorLockedLabel,
  eventScanFromBlock,
  examplesAllowed,
  filterNewlySeeded,
  legacySeedKey,
  netSeedCommitUsd,
  resolveMineUsd,
  seedKey,
  seedStatus,
  weightsLabel,
  withCommitment,
} from "../src/seedingLogic.ts";

const seed = (over = {}) => ({
  kind: "itoken",
  id: "0xAbC0000000000000000000000000000000000001",
  name: "Inverse NVIDIA",
  symbol: "iNVDA",
  committedUsd: 200,
  targetUsd: 200,
  seeders: 2,
  deadline: 0,
  status: "seeded",
  mineUsd: 50,
  ...over,
});

test("examples only on a chain with no deployment", () => {
  assert.equal(examplesAllowed(false), true);
  // A live deployment with no i tokens or no seeder yet must show an empty state.
  assert.equal(examplesAllowed(true), false);
});

test("example seeds are never seedable and never alert", () => {
  const ex = seed({ example: true, mineUsd: 200 });
  assert.throws(() => assertSeedable(ex), /example/i);
  assert.doesNotThrow(() => assertSeedable(seed()));
  assert.deepEqual(filterNewlySeeded([ex], new Set(), 4663), []);
});

test("fully seeded alert fires for an i token the wallet seeded", () => {
  const s = seed();
  assert.deepEqual(filterNewlySeeded([s], new Set(), 4663), [s]);
  assert.deepEqual(filterNewlySeeded([seed({ mineUsd: 0 })], new Set(), 4663), []);
  assert.deepEqual(filterNewlySeeded([seed({ status: "seeding" })], new Set(), 4663), []);
});

test("seen alerts stay seen, per chain, with the old key still honoured", () => {
  const s = seed();
  assert.deepEqual(filterNewlySeeded([s], new Set([seedKey(4663, s)]), 4663), []);
  assert.deepEqual(filterNewlySeeded([s], new Set([legacySeedKey(s)]), 4663), []);
  // Dismissed on another chain does not dismiss it here. Basket round numbers repeat.
  const basket = seed({ kind: "basket", id: "0", symbol: "SHYPE" });
  assert.deepEqual(filterNewlySeeded([basket], new Set([seedKey(8453, basket)]), 4663), [basket]);
});

test("own commitment survives executeSeed through the local record", () => {
  const key = commitmentKey(4663, "0xWALLET", "0xTOKEN");
  assert.equal(key, commitmentKey(4663, "0xwallet", "0xtoken"));
  assert.notEqual(key, commitmentKey(8453, "0xwallet", "0xtoken"));

  let records = withCommitment({}, key, 50);
  assert.equal(records[key], 50);
  // After the fill the contract reads zero. The record is what the alert uses.
  assert.equal(resolveMineUsd({ filled: true, onchainMineUsd: 0, recordedUsd: records[key] }), 50);
  // Before the fill the contract is the truth, so a refund is not resurrected.
  assert.equal(resolveMineUsd({ filled: false, onchainMineUsd: 0, recordedUsd: 50 }), 0);
  assert.equal(resolveMineUsd({ filled: false, onchainMineUsd: 50, recordedUsd: undefined }), 50);
  assert.equal(resolveMineUsd({ filled: true, onchainMineUsd: 0, recordedUsd: undefined }), 0);

  // Syncing a refund forgets the record, and the input is not mutated.
  const before = { ...records };
  records = withCommitment(records, key, 0);
  assert.equal(records[key], undefined);
  assert.deepEqual(before, { [key]: 50 });
});

test("event recovery nets commitments against refunds", () => {
  assert.equal(netSeedCommitUsd([50_000_000n, 25_000_000n], [], 6), 75);
  assert.equal(netSeedCommitUsd([50_000_000n], [50_000_000n], 6), 0);
  assert.equal(netSeedCommitUsd([50_000_000n], [50_000_000n, 10_000_000n], 6), 0);
  assert.equal(netSeedCommitUsd([], [], 6), 0);
});

test("seed status follows the contract rules", () => {
  const base = { committedUsd: 100, targetUsd: 200, deadline: 1000, filled: false };
  assert.equal(seedStatus(base, 500), "seeding");
  assert.equal(seedStatus({ ...base, committedUsd: 200 }, 500), "ready");
  assert.equal(seedStatus(base, 1500), "refunding");
  assert.equal(seedStatus({ ...base, committedUsd: 200 }, 1500), "refunding", "full but past the deadline: refunds only");
  assert.equal(seedStatus({ ...base, filled: true }, 1500), "seeded");
});

test("event recovery scan starts at the deploy block when recorded", () => {
  assert.equal(eventScanFromBlock(12_345), 12_345n);
  assert.equal(eventScanFromBlock(0), 0n);
  assert.equal(eventScanFromBlock(undefined), 0n);
  assert.equal(eventScanFromBlock(null), 0n);
  assert.equal(eventScanFromBlock(-1), 0n);
  assert.equal(eventScanFromBlock(1.5), 0n);
});

test("creator fee and weights disclosure", () => {
  assert.equal(bpsPercent(25), "0.25%");
  assert.equal(bpsPercent(50), "0.5%");
  assert.equal(creatorFeeLabel(25), "Creator fee 0.25% on mints");
  assert.equal(creatorFeeLabel(50), "Creator fee 0.5% on mints");
  assert.equal(creatorFeeLabel(0), "No creator fee");
  assert.equal(creatorFeeLabel(undefined), undefined);
  assert.equal(
    weightsLabel([
      { symbol: "TSLA", weightBps: 3000 },
      { symbol: "NVDA", weightBps: 4000 },
      { symbol: "AAPL", weightBps: 500 },
    ]),
    "NVDA 40% · TSLA 30% · AAPL 5%",
  );
  // The locked amount, not a larger opening commitment the creator could withdraw.
  assert.equal(creatorLockedLabel(100), "Creator locked $100");
  assert.equal(creatorLockedLabel(4.8), "Creator locked $4.80");
  assert.equal(creatorLockedLabel(1_250), "Creator locked $1,250");
  assert.equal(creatorLockedLabel(undefined), undefined);
  assert.equal(weightsLabel(undefined), undefined);
  assert.equal(weightsLabel([]), undefined);
});
