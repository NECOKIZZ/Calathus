import { test } from "node:test";
import assert from "node:assert/strict";
import {
  planHedge,
  planCash,
  resetDue,
  heartbeatDue,
  formatPrice,
  formatSize,
  floorToStep,
} from "../src/planner.mjs";

const base = { navUsd: 1000, markPx: 150, szDecimals: 3 };

test("hedge: in band holds, buys and sales net into the delta", () => {
  // Short $950 on $1000 NAV = 0.95x, inside 0.90-1.11: no trade even
  // though the net delta to -1x is $50.
  const plan = planHedge({ ...base, signedNotionalUsd: -950 });
  assert.equal(plan.action, "hold");
  assert.equal(plan.reason, "in-band");
  assert.equal(plan.deltaUsd, -50);
});

test("hedge: below band sells more short", () => {
  const plan = planHedge({ ...base, signedNotionalUsd: -800 });
  assert.equal(plan.action, "trade");
  assert.equal(plan.reason, "below-band");
  assert.equal(plan.side, "sell");
  // delta = -1000 - (-800) = -200; size = floor(200/150, 3dp) = 1.333
  assert.equal(plan.size, "1.333");
  assert.ok(Math.abs(plan.notionalUsd - 199.95) < 0.01);
  // sell limit = 150 * (1 - 15bps) = 149.775 -> 5 sig figs: 149.78 (3dp cap 6-3=3)
  assert.equal(plan.price, "149.78");
});

test("hedge: above band buys to cover", () => {
  const plan = planHedge({ ...base, signedNotionalUsd: -1200 });
  assert.equal(plan.action, "trade");
  assert.equal(plan.reason, "above-band");
  assert.equal(plan.side, "buy");
  assert.equal(plan.size, "1.333");
  assert.equal(plan.price, "150.23"); // 150 * 1.0015 = 150.225 -> 150.23 (5sf, 3dp)
});

test("hedge: wrong sign always trades, even inside the band", () => {
  const plan = planHedge({ ...base, signedNotionalUsd: 100 });
  assert.equal(plan.action, "trade");
  assert.equal(plan.reason, "wrong-sign");
  assert.equal(plan.side, "sell");
  // delta = -1100, size = floor(1100/150) = 7.333
  assert.equal(plan.size, "7.333");
});

test("hedge: reset due trades back to 1x inside the band", () => {
  const plan = planHedge({ ...base, signedNotionalUsd: -950, resetDue: true });
  assert.equal(plan.action, "trade");
  assert.equal(plan.reason, "daily-reset");
  assert.equal(plan.side, "sell");
  assert.equal(plan.size, "0.333"); // $50 / $150
});

test("hedge: $10 minimum blocks small deltas outside the band", () => {
  // NAV $20, short $10 = 0.5x (below band) but delta is exactly $10...
  const atMin = planHedge({ navUsd: 20, markPx: 150, szDecimals: 3, signedNotionalUsd: -10 });
  assert.equal(atMin.action, "hold"); // size floors to 0.066 = $9.90 < $10
  assert.equal(atMin.reason, "below-min-after-rounding");
  // NAV $15, short $8: delta $7 < $10 and no reset/wrong-sign.
  const below = planHedge({ navUsd: 15, markPx: 150, szDecimals: 3, signedNotionalUsd: -8 });
  assert.equal(below.action, "hold");
  assert.equal(below.reason, "below-min-trade");
});

test("hedge: tick size floors size, never overshoots", () => {
  assert.equal(floorToStep(0.6669, 3), 0.666);
  assert.equal(floorToStep(1, 0), 1);
  assert.equal(floorToStep(0.999, 0), 0);
  const plan = planHedge({ navUsd: 1000, markPx: 333, szDecimals: 0, signedNotionalUsd: 0 });
  assert.equal(plan.size, "3"); // 1000/333 = 3.003 -> 3
  assert.equal(plan.notionalUsd, 999);
});

test("hedge: per-trade cap bounds the delta", () => {
  const plan = planHedge({ ...base, signedNotionalUsd: 0, maxTradeUsd: 300 });
  assert.equal(plan.action, "trade");
  assert.equal(plan.capped, true);
  assert.equal(plan.size, "2"); // $300 / $150
  assert.equal(plan.notionalUsd, 300);
});

test("hedge: zero NAV or missing mark holds", () => {
  assert.equal(planHedge({ ...base, navUsd: 0, signedNotionalUsd: 0 }).reason, "nav-zero");
  assert.equal(
    planHedge({ ...base, markPx: 0, signedNotionalUsd: -500 }).reason,
    "mark-missing",
  );
});

test("price format: 5 sig figs and 6-szDecimals decimals", () => {
  assert.equal(formatPrice(150.226, 3), "150.23");
  assert.equal(formatPrice(149.774, 3), "149.77");
  assert.equal(formatPrice(0.00123456, 2), "0.0012"); // 4dp cap (6-2) binds first
  assert.equal(formatPrice(12345.6, 3), "12346"); // integer at this magnitude
  assert.equal(formatPrice(99.9999, 5), "100"); // 1dp cap (6-5), trailing stripped
  assert.equal(formatPrice(150, 3), "150");
  assert.equal(formatSize(1.5, 3), "1.5");
  assert.equal(formatSize(2, 3), "2");
});

test("cash: excess idle bridges to core, then to perp", () => {
  const plan = planCash({
    navUsd: 1000,
    idleUsd: 400,
    spotUsdcUsd: 0,
    perpAccountValueUsd: 600,
    signedNotionalUsd: -1000,
    queuedGrossUsd: 0,
  });
  assert.equal(plan.direction, "to-core");
  assert.equal(plan.targetIdleUsd, 100);
  assert.deepEqual(
    plan.steps.map((s) => s.action),
    ["bridgeToCore", "moveToPerp"],
  );
  assert.equal(plan.steps[0].usd, 300);
});

test("cash: idle in band with spot sitting idle sweeps spot to perp", () => {
  const plan = planCash({
    navUsd: 1000,
    idleUsd: 100,
    spotUsdcUsd: 250,
    perpAccountValueUsd: 650,
    signedNotionalUsd: -1000,
  });
  assert.deepEqual(plan.steps.map((s) => s.action), ["moveToPerp"]);
  assert.equal(plan.steps[0].usd, 250);
});

test("cash: idle in band, no spot: no steps", () => {
  const plan = planCash({
    navUsd: 1000,
    idleUsd: 110,
    spotUsdcUsd: 0,
    perpAccountValueUsd: 890,
    signedNotionalUsd: -1000,
  });
  assert.equal(plan.direction, "none");
  assert.equal(plan.steps.length, 0);
});

test("cash: low idle refills perp -> spot -> evm, bounded by margin buffer", () => {
  const plan = planCash({
    navUsd: 1000,
    idleUsd: 0,
    spotUsdcUsd: 0,
    perpAccountValueUsd: 1000,
    signedNotionalUsd: -1000,
    queuedGrossUsd: 0,
  });
  assert.equal(plan.direction, "to-evm");
  assert.deepEqual(
    plan.steps.map((s) => s.action),
    ["moveToSpot", "bridgeToEvm"],
  );
  assert.equal(plan.steps[0].usd, 100); // need = 10% of NAV
  assert.equal(plan.steps[1].usd, 100);
  assert.equal(plan.shortfallUsd, 0);
});

test("cash: never plans a move under a cent (it would round to 0 and revert Zero())", () => {
  // Week simulation, 19 Dec 2026: the queue was 0.5 cents short and free perp margin was
  // $0.0000003. The runner planned moveToSpot(0.0000003), which floors to 0 units and
  // reverts Zero(); it planned the same move every cycle and never reached the hedge.
  const plan = planCash({
    navUsd: 100,
    idleUsd: 99.995,
    spotUsdcUsd: 0,
    perpAccountValueUsd: 20.0000003,
    signedNotionalUsd: -100,
    queuedGrossUsd: 100,
  });
  assert.equal(plan.queuePriority, true);
  assert.ok(plan.steps.every((s) => s.usd >= 0.01), JSON.stringify(plan.steps));
  assert.equal(plan.steps.length, 0);
});

test("hedge: zero NAV to hedge with a short open closes the short", () => {
  const plan = planHedge({ ...base, navUsd: 0, signedNotionalUsd: -300 });
  assert.equal(plan.action, "trade");
  assert.equal(plan.side, "buy");
  assert.ok(Math.abs(plan.notionalUsd - 300) < 1);
});

test("cash: spot already covering the need skips the perp leg", () => {
  const plan = planCash({
    navUsd: 1000,
    idleUsd: 20,
    spotUsdcUsd: 500,
    perpAccountValueUsd: 480,
    signedNotionalUsd: -1000,
  });
  assert.deepEqual(plan.steps.map((s) => s.action), ["bridgeToEvm"]);
  assert.equal(plan.steps[0].usd, 80);
});

test("cash: queue waiting overrides tolerance and targets the queue gross", () => {
  // Idle $90 is inside the 10% +/- 2% band, but the queue is owed $300.
  const plan = planCash({
    navUsd: 1000,
    idleUsd: 90,
    spotUsdcUsd: 0,
    perpAccountValueUsd: 910,
    signedNotionalUsd: -1000,
    queuedGrossUsd: 300,
  });
  assert.equal(plan.queuePriority, true);
  assert.equal(plan.targetIdleUsd, 300);
  assert.equal(plan.direction, "to-evm");
  assert.equal(plan.steps[0].action, "moveToSpot");
  assert.equal(plan.steps[0].usd, 210);
  assert.equal(plan.steps[1].usd, 210);
});

test("cash: margin buffer bounds perp withdrawal and reports shortfall", () => {
  // Perp value $250, buffer 20% of $1000 notional = $200, so only $50 can
  // move; queue needs $300, idle $0: shortfall $250.
  const plan = planCash({
    navUsd: 1000,
    idleUsd: 0,
    spotUsdcUsd: 0,
    perpAccountValueUsd: 250,
    signedNotionalUsd: -1000,
    queuedGrossUsd: 300,
  });
  assert.equal(plan.steps[0].usd, 50);
  assert.equal(plan.shortfallUsd, 250);
});

test("cash: never plans both directions", () => {
  const scenarios = [
    { navUsd: 1000, idleUsd: 900, spotUsdcUsd: 0, perpAccountValueUsd: 100, signedNotionalUsd: -1000, queuedGrossUsd: 500 },
    { navUsd: 1000, idleUsd: 0, spotUsdcUsd: 900, perpAccountValueUsd: 100, signedNotionalUsd: -1000, queuedGrossUsd: 0 },
    { navUsd: 1000, idleUsd: 100, spotUsdcUsd: 100, perpAccountValueUsd: 800, signedNotionalUsd: -1000, queuedGrossUsd: 100 },
  ];
  const toCore = new Set(["bridgeToCore", "moveToPerp"]);
  for (const s of scenarios) {
    const plan = planCash(s);
    const dirs = new Set(plan.steps.map((x) => (toCore.has(x.action) ? "core" : "evm")));
    assert.ok(dirs.size <= 1, `mixed directions: ${JSON.stringify(plan.steps)}`);
  }
});

test("resetDue: 21:00 UTC boundary and lastResetDay", () => {
  const day = Math.floor(Date.UTC(2026, 11, 19) / 86400000);
  const at2059 = Date.UTC(2026, 11, 19, 20, 59, 59);
  const at2100 = Date.UTC(2026, 11, 19, 21, 0, 0);
  assert.equal(resetDue(at2059, day - 1), false);
  assert.equal(resetDue(at2100, day - 1), true);
  assert.equal(resetDue(at2100, day), false); // already reset today
  assert.equal(resetDue(at2100 / 1000, day - 1), true); // epoch seconds too
});

test("heartbeatDue: ok / warn / critical and checkpoint range", () => {
  const now = Date.UTC(2026, 11, 19, 12, 0, 0) / 1000;
  assert.equal(heartbeatDue(now - 3600, now, 10000).level, "ok");
  assert.equal(heartbeatDue(now - 21 * 3600, now, 10000).level, "warn");
  const critical = heartbeatDue(now - 27 * 3600, now, 10000);
  assert.equal(critical.level, "critical");
  assert.equal(critical.mintsPausedRisk, true);
  assert.equal(critical.shouldCheckpoint, true);
  // Outside 0.99-1.01 a checkpoint would revert on chain.
  assert.equal(heartbeatDue(now - 27 * 3600, now, 12000).canCheckpoint, false);
  assert.equal(heartbeatDue(0, now, 10000).level, "critical"); // never checkpointed
});

test("planner: checkpoint window allows a $12 gap for small tokens", async () => {
  const { checkpointInRange } = await import("../src/planner.mjs");
  // $100 NAV at 1.05x is $5 off: inside the $12 floor, outside 1%.
  assert.equal(checkpointInRange(10500, 100), true);
  // $100 NAV at 1.2x is $20 off: refused.
  assert.equal(checkpointInRange(12000, 100), false);
  // $10,000 NAV at 1.005x: inside 1%. At 1.02x: $200 off, refused.
  assert.equal(checkpointInRange(10050, 10000), true);
  assert.equal(checkpointInRange(10200, 10000), false);
  // Without NAV only the 1% window applies.
  assert.equal(checkpointInRange(10500), false);
});

test("cash: a queue short by under a cent moves a cent when there is one to move", () => {
  // Same week: the queue was a fraction of a cent short with free perp margin. The plan
  // was empty every cycle (steps under a cent are left out), so the sale was never paid.
  const plan = planCash({
    navUsd: 2.35,
    idleUsd: 1.1993,
    spotUsdcUsd: 0,
    perpAccountValueUsd: 1.15,
    signedNotionalUsd: -2.49,
    queuedGrossUsd: 1.19935,
  });
  assert.equal(plan.queuePriority, true);
  assert.deepEqual(plan.steps.map((s) => [s.action, s.usd]), [["moveToSpot", 0.01], ["bridgeToEvm", 0.01]]);
  assert.equal(plan.shortfallUsd, 0);
});
