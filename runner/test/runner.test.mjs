import { test } from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../src/config.mjs";
import { createRunner } from "../src/runner.mjs";
import { createHyperliquidClient } from "../src/hyperliquid.mjs";
import { createContractClient } from "../src/contract.mjs";

const TEST_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
const NOW_MS = Date.UTC(2026, 11, 19, 12, 0, 0); // midday UTC, no reset due
const NOW_SEC = NOW_MS / 1000;
const TODAY = Math.floor(NOW_SEC / 86400);

function makeConfig(envOverrides = {}) {
  return loadConfig({
    TOKEN_ADDRESS: "0x1111111111111111111111111111111111111111",
    COIN: "xyz:NVDA",
    PERP_DEX_INDEX: "1",
    PERP_ASSET_ID: "110002",
    SZ_DECIMALS: "3",
    ...envOverrides,
  });
}

function makeState(overrides = {}) {
  return {
    signedNotionalUsd: -1000,
    perpAccountValueUsd: 900,
    spotUsdcUsd: 0,
    markPx: 150,
    spotPx: 150,
    coreTime: NOW_SEC,
    l1Block: 12345,
    idleUsd: 100,
    navUsd: 1000,
    navPerShare: 1,
    leverageBps: 10000,
    rebalanceDue: false,
    trackingGapBps: 0,
    queuedGrossUsd: 0,
    isFrozen: false,
    seeded: true,
    breakerTripped: false,
    lastCheckpointAt: NOW_SEC - 3600,
    lastResetDay: TODAY,
    agents: ["0x2222222222222222222222222222222222222222", "0x0", "0x0"],
    isOperator: true,
    readErrors: {},
    ...overrides,
  };
}

function makeHarness({ config = makeConfig(), state = makeState(), nowMs = NOW_MS, nowFn, files = {}, placeIocOrder, fail = [] } = {}) {
  const calls = [];
  const logs = [];
  const fileStore = { ...files };
  const record = (name) => async (...args) => {
    calls.push([name, ...args]);
    if (fail.includes(name)) throw new Error(`${name} reverted: Zero()`);
    return { status: config.dryRun ? "dry-run" : "sent", hash: config.dryRun ? null : "0xabc" };
  };
  const contract = {
    readState: async () => {
      calls.push(["readState"]);
      return state;
    },
    validateOnChainConfig: async () => ({ perpAsset: 10002, perpDexIndex: 1 }),
    bridgeToCore: record("bridgeToCore"),
    bridgeToEvm: record("bridgeToEvm"),
    moveToPerp: record("moveToPerp"),
    moveToSpot: record("moveToSpot"),
    checkpoint: record("checkpoint"),
    processRedemptions: record("processRedemptions"),
    processMints: record("processMints"),
    tripBreaker: record("tripBreaker"),
  };
  const hyperliquid = {
    validateMarket: async () => ({ coin: config.coin, assetId: 110002, szDecimals: 3, markPx: 150 }),
    placeIocOrder: placeIocOrder ?? (async (order) => {
      calls.push(["placeIocOrder", order]);
      return config.dryRun
        ? { status: "dry-run", filledSize: 0, avgPx: null, oid: null }
        : { status: "filled", filledSize: Number(order.size), avgPx: 150, oid: 7 };
    }),
  };
  const runner = createRunner({
    config,
    contract,
    hyperliquid,
    logger: (line) => logs.push(line),
    nowFn: nowFn ?? (() => nowMs),
    fileExists: (p) => p in fileStore,
    readFile: (p) => fileStore[p],
    writeFile: (p, body) => {
      fileStore[p] = body;
    },
    fetchImpl: async () => ({ ok: true }),
    sleep: async () => {},
  });
  return { runner, calls, logs, fileStore, config, setState: (next) => { state = next; } };
}

const callNames = (calls) => calls.map((c) => c[0]);

test("runner: in-band cycle does nothing but heartbeat", async () => {
  const { runner, calls, fileStore } = makeHarness();
  const result = await runner.runCycle();
  assert.equal(result.status, "ok");
  assert.deepEqual(callNames(calls), ["readState"]);
  assert.ok(fileStore["heartbeat.json"].includes('"status": "ok"'));
});

test("runner: dry-run hedge logs intended order, spends no daily cap", async () => {
  const state = makeState({ signedNotionalUsd: -800, leverageBps: 8000 });
  const { runner, calls, logs, fileStore } = makeHarness({ state });
  const result = await runner.runCycle();
  assert.equal(result.status, "ok");
  assert.ok(callNames(calls).includes("placeIocOrder"));
  const order = calls.find((c) => c[0] === "placeIocOrder")[1];
  assert.equal(order.isBuy, false);
  assert.equal(order.size, "1.333");
  assert.ok(logs.some((l) => l.event === "dry-run-order"));
  assert.equal(runner.daily.notionalUsd, 0);
  assert.equal(fileStore["runner-state.json"], undefined);
});

test("runner: frozen skips moves, trades and checkpoint", async () => {
  const state = makeState({
    isFrozen: true,
    idleUsd: 900,
    signedNotionalUsd: -100,
    leverageBps: 1000,
  });
  const { runner, calls } = makeHarness({ state });
  const result = await runner.runCycle();
  assert.equal(result.status, "frozen");
  assert.deepEqual(callNames(calls), ["readState"]);
});

test("runner: kill switch halts before any read", async () => {
  const { runner, calls, logs } = makeHarness({ files: { "kill-switch": "" } });
  const result = await runner.runCycle();
  assert.equal(result.status, "halted-kill-switch");
  assert.deepEqual(calls, []);
  assert.ok(logs.some((l) => l.level === "alert" && l.event === "kill-switch-active"));
});

test("runner: one cash move per cycle, hedge waits for the freeze", async () => {
  const state = makeState({ idleUsd: 400, signedNotionalUsd: -800, leverageBps: 8000 });
  const { runner, calls } = makeHarness({ state });
  const result = await runner.runCycle();
  assert.equal(result.status, "cash-move");
  assert.deepEqual(callNames(calls), ["readState", "bridgeToCore"]);
  assert.equal(calls[1][1], 300);
});

test("runner: queue payable processes redemptions before any bridge", async () => {
  const state = makeState({ idleUsd: 300, queuedGrossUsd: 200 });
  const { runner, calls } = makeHarness({ state });
  const result = await runner.runCycle();
  assert.equal(result.status, "ok");
  assert.ok(callNames(calls).includes("processRedemptions"));
  assert.ok(!callNames(calls).includes("bridgeToCore"));
});

test("runner: a queue under $10 is paid once cash covers it", async () => {
  // A seller's last share or more can queue under the $10 minimum. Before, the runner
  // waited for $10 of idle cash, which a nearly empty token never has again.
  const state = makeState({ idleUsd: 3.97, queuedGrossUsd: 3.9, navUsd: 6.6, perpAccountValueUsd: 2.6, signedNotionalUsd: -6.7 });
  const { runner, calls } = makeHarness({ state });
  await runner.runCycle();
  assert.ok(callNames(calls).includes("processRedemptions"));
});

test("runner: a small queue is not paid before cash covers it", async () => {
  const state = makeState({ idleUsd: 2, queuedGrossUsd: 3.9 });
  const { runner, calls } = makeHarness({ state });
  await runner.runCycle();
  assert.ok(!callNames(calls).includes("processRedemptions"));
});

test("runner: queue refill pays the head first, then moves perp to spot, one move only", async () => {
  const state = makeState({ idleUsd: 90, queuedGrossUsd: 300, perpAccountValueUsd: 910 });
  const { runner, calls } = makeHarness({ state });
  const result = await runner.runCycle();
  assert.equal(result.status, "cash-move");
  // $90 covers at least one $10 entry, so the head is paid now instead of waiting for
  // cash to cover all $300; then the state is read again and the refill planned.
  const names = callNames(calls).filter((n) => n !== "readState"); // a live run reads again after paying
  assert.deepEqual(names, ["processRedemptions", "moveToSpot"]);
  assert.equal(calls[calls.length - 1][1], 210);
});

test("runner: a queue payout that reverts does not stop the round", async () => {
  // processRedemptions reverts while the mark is more than 3% from spot (MarkOffSpot).
  // Before, that threw out of the cycle and the cash refill never ran.
  const state = makeState({ idleUsd: 90, queuedGrossUsd: 300, perpAccountValueUsd: 910 });
  const { runner, calls, logs } = makeHarness({ state, fail: ["processRedemptions"] });
  const result = await runner.runCycle();
  assert.equal(result.status, "cash-move");
  assert.ok(callNames(calls).includes("moveToSpot"));
  assert.ok(logs.some((l) => l.event === "process-redemptions-failed"));
});

test("runner: a failed money move does not stop the hedge", async () => {
  // Excess idle cash plans a bridge, and leverage is below the band. The bridge
  // reverts; before the fix the whole cycle threw here and never hedged.
  const state = makeState({ idleUsd: 400, signedNotionalUsd: -800, leverageBps: 8000 });
  const { runner, calls, logs } = makeHarness({ state, fail: ["bridgeToCore"] });
  const result = await runner.runCycle();
  assert.equal(result.status, "ok");
  assert.ok(logs.some((l) => l.event === "cash-move-failed"));
  assert.ok(callNames(calls).includes("placeIocOrder"));
});

test("runner: hedges only the NAV that is not queued to leave", async () => {
  // $500 of the $1,000 NAV is queued and cash covers it: the short is cut to $500.
  const state = makeState({ idleUsd: 600, queuedGrossUsd: 500 });
  const { runner, calls } = makeHarness({ state });
  await runner.runCycle();
  const order = calls.find((c) => c[0] === "placeIocOrder")?.[1];
  assert.ok(order, "an order was placed");
  assert.equal(order.isBuy, true);
  assert.ok(Math.abs(Number(order.size) * 150 - 500) < 1);
});

test("runner: daily reset trades to 1x then checkpoints", async () => {
  const nowMs = Date.UTC(2026, 11, 19, 21, 30, 0);
  const state = makeState({
    signedNotionalUsd: -950,
    leverageBps: 9500,
    lastResetDay: TODAY - 1,
    lastCheckpointAt: NOW_SEC - 3600,
  });
  const { runner, calls } = makeHarness({ state, nowMs });
  const result = await runner.runCycle();
  assert.equal(result.status, "ok");
  assert.deepEqual(callNames(calls), ["readState", "placeIocOrder", "checkpoint"]);
});

test("runner: reset checkpoint fires even when already at 1x (no trade)", async () => {
  const nowMs = Date.UTC(2026, 11, 19, 21, 5, 0);
  const state = makeState({ lastResetDay: TODAY - 1 });
  const { runner, calls } = makeHarness({ state, nowMs });
  await runner.runCycle();
  assert.deepEqual(callNames(calls), ["readState", "checkpoint"]);
});

test("runner: big hedge checkpoints when it lands at 1x", async () => {
  const config = makeConfig({ BIG_HEDGE_USD: "100" });
  const state = makeState({ signedNotionalUsd: -800, leverageBps: 8000 });
  const { runner, calls } = makeHarness({ config, state });
  await runner.runCycle();
  assert.deepEqual(callNames(calls), ["readState", "placeIocOrder", "checkpoint"]);
});

test("runner: daily cap blocks the order and alerts", async () => {
  const state = makeState({ signedNotionalUsd: -800, leverageBps: 8000 });
  const files = {
    "runner-state.json": JSON.stringify({
      day: new Date(NOW_MS).toISOString().slice(0, 10),
      notionalUsd: 4995,
      trades: 9,
    }),
  };
  const { runner, calls, logs } = makeHarness({ state, files });
  await runner.runCycle();
  assert.ok(!callNames(calls).includes("placeIocOrder"));
  assert.ok(logs.some((l) => l.event === "daily-cap-reached"));
});

test("runner: the daily limit grows with the fund (4x NAV), past the old $5,000", async () => {
  // A $100k fund 20% under-hedged after $6,000 of trading today: the old fixed $5,000
  // left it unhedged until midnight; 4x NAV allows $400,000.
  const state = makeState({ navUsd: 100_000, idleUsd: 10_000, perpAccountValueUsd: 90_000, signedNotionalUsd: -80_000, leverageBps: 8000 });
  const files = {
    "runner-state.json": JSON.stringify({ day: new Date(NOW_MS).toISOString().slice(0, 10), notionalUsd: 6000, trades: 9 }),
  };
  const { runner, calls, logs } = makeHarness({ state, files });
  await runner.runCycle();
  assert.ok(callNames(calls).includes("placeIocOrder"));
  assert.ok(!logs.some((l) => l.event === "daily-cap-reached"));
});

test("runner: heartbeat reports the NAV-based daily cap after a live fill", async () => {
  const config = makeConfig({ DRY_RUN: "false", AGENT_PRIVATE_KEY: TEST_KEY });
  const state = makeState({ navUsd: 100_000, idleUsd: 10_000, perpAccountValueUsd: 90_000, signedNotionalUsd: -80_000, leverageBps: 8000 });
  const { runner, fileStore } = makeHarness({ config, state });
  await runner.runCycle();
  const heartbeat = JSON.parse(fileStore["heartbeat.json"]);
  assert.equal(heartbeat.dailyCapUsd, 400_000, "4x NAV, not the $5,000 floor");
  assert.ok(heartbeat.dailyNotionalUsd > 0, "the fill was recorded");
});

test("runner: a small fund keeps the $5,000 floor, and a set ceiling still binds", async () => {
  const config = makeConfig({ MAX_DAILY_NOTIONAL_USD: "6000" });
  const state = makeState({ navUsd: 100_000, idleUsd: 10_000, perpAccountValueUsd: 90_000, signedNotionalUsd: -80_000, leverageBps: 8000 });
  const files = {
    "runner-state.json": JSON.stringify({ day: new Date(NOW_MS).toISOString().slice(0, 10), notionalUsd: 5995, trades: 9 }),
  };
  const { runner, calls, logs } = makeHarness({ config, state, files });
  await runner.runCycle();
  assert.ok(!callNames(calls).includes("placeIocOrder"));
  const alert = logs.find((l) => l.event === "daily-cap-reached");
  assert.equal(alert.dailyCapUsd, 6000);
});

test("runner: a freeze that lasts 30 minutes (a bridge that has not landed) alerts once", async () => {
  let now = NOW_MS;
  const { runner, logs } = makeHarness({ state: makeState({ isFrozen: true }), nowFn: () => now });
  await runner.runCycle();
  now += 29 * 60_000;
  await runner.runCycle();
  assert.equal(logs.filter((l) => l.event === "bridge-not-landed").length, 0);
  now += 2 * 60_000;
  await runner.runCycle();
  now += 60_000;
  await runner.runCycle();
  assert.equal(logs.filter((l) => l.event === "bridge-not-landed").length, 1);
});

test("runner: fills queued buys first once nothing is moving", async () => {
  const config = makeConfig({ DRY_RUN: "false", AGENT_PRIVATE_KEY: TEST_KEY });
  const { runner, calls } = makeHarness({ config, state: makeState({ queuedMintUsd: 120 }) });
  await runner.runCycle();
  assert.equal(callNames(calls)[1], "processMints");
});

test("runner: no buy filling while frozen", async () => {
  const { runner, calls } = makeHarness({ state: makeState({ queuedMintUsd: 120, isFrozen: true }) });
  await runner.runCycle();
  assert.ok(!callNames(calls).includes("processMints"));
});

test("runner: a money move that changes nothing twice is alerted and not retried for a while", async () => {
  const config = makeConfig({ DRY_RUN: "false", AGENT_PRIVATE_KEY: TEST_KEY, FAILED_MOVE_BACKOFF_CYCLES: "3" });
  // Cash is low, so the plan is to bring money back from the perp; Core rejects it
  // every time, so spot never moves.
  const state = makeState({ idleUsd: 20, spotUsdcUsd: 0, perpAccountValueUsd: 980, navUsd: 1000 });
  const { runner, calls, logs } = makeHarness({ config, state });
  for (let i = 0; i < 4; i++) await runner.runCycle();
  const moves = calls.filter((c) => c[0] === "moveToSpot").length;
  assert.equal(moves, 2, "sent twice, then held back");
  assert.ok(logs.some((l) => l.event === "money-move-failing"));
  assert.ok(logs.some((l) => l.event === "money-move-skipped"));
});

test("runner: a money move that shows up is not flagged", async () => {
  const config = makeConfig({ DRY_RUN: "false", AGENT_PRIVATE_KEY: TEST_KEY });
  let state = makeState({ idleUsd: 20, spotUsdcUsd: 0, perpAccountValueUsd: 980, navUsd: 1000 });
  const h = makeHarness({ config, state });
  await h.runner.runCycle();
  const moved = h.calls.find((c) => c[0] === "moveToSpot");
  assert.ok(moved);
  h.setState({ ...state, spotUsdcUsd: moved[1], perpAccountValueUsd: 980 - moved[1] });
  await h.runner.runCycle();
  assert.ok(!h.logs.some((l) => l.event === "money-move-no-effect"));
});

test("config: daily limit defaults are 4x NAV, $5,000 floor, no ceiling", () => {
  const c = makeConfig();
  assert.equal(c.maxDailyNotionalBps, 40000);
  assert.equal(c.minDailyNotionalUsd, 5000);
  assert.equal(c.maxDailyNotionalUsd, 0);
});

test("runner: live order records daily notional and persists it", async () => {
  const config = makeConfig({ DRY_RUN: "false", AGENT_PRIVATE_KEY: TEST_KEY });
  const state = makeState({ signedNotionalUsd: -800, leverageBps: 8000 });
  const { runner, fileStore } = makeHarness({ config, state });
  await runner.runCycle();
  assert.ok(runner.daily.notionalUsd > 199 && runner.daily.notionalUsd < 201);
  const persisted = JSON.parse(fileStore["runner-state.json"]);
  assert.equal(persisted.trades, 1);
});

test("runner: startup fails closed when agent is not an operator (live)", async () => {
  const config = makeConfig({ DRY_RUN: "false", AGENT_PRIVATE_KEY: TEST_KEY });
  const state = makeState({ isOperator: false });
  const { runner } = makeHarness({ config, state });
  await assert.rejects(() => runner.startup(), /not an operator/);
});

test("clients: dry-run hyperliquid order sends nothing", async () => {
  const config = makeConfig({ AGENT_PRIVATE_KEY: TEST_KEY });
  let fetchCalls = 0;
  const hl = createHyperliquidClient(config, {
    fetchImpl: async () => {
      fetchCalls++;
      throw new Error("must not be called");
    },
  });
  const result = await hl.placeIocOrder({
    assetId: 110002,
    isBuy: true,
    price: "150.23",
    size: "1.333",
  });
  assert.equal(result.status, "dry-run");
  assert.equal(fetchCalls, 0);
});

test("clients: dry-run contract write sends nothing", async () => {
  const config = makeConfig({ AGENT_PRIVATE_KEY: TEST_KEY });
  const contract = createContractClient(config, {
    publicClient: {
      simulateContract: async () => {
        throw new Error("must not simulate in dry-run");
      },
      readContract: async () => {
        throw new Error("unused");
      },
    },
    walletClient: {
      writeContract: async () => {
        throw new Error("must not send in dry-run");
      },
    },
  });
  const result = await contract.bridgeToCore(123.456789);
  assert.equal(result.status, "dry-run");
  assert.equal(result.functionName, "bridgeToCore");
  assert.deepEqual(result.args, ["123456789"]); // floored 6-decimal units
});

test("clients: validateMarket fails closed on asset id mismatch", async () => {
  const config = makeConfig();
  const hl = createHyperliquidClient(config, {
    fetchImpl: async () => ({
      ok: true,
      text: async () =>
        JSON.stringify([
          {
            universe: [
              { name: "xyz:TSLA", szDecimals: 3 },
              { name: "xyz:AAPL", szDecimals: 3 },
              { name: "xyz:NVDA", szDecimals: 3 },
              { name: "xyz:MSFT", szDecimals: 3 },
            ],
          },
          [{}, {}, { markPx: "150.0" }, {}],
        ]),
    }),
  });
  // NVDA is index 2 here, matching config: passes.
  const ok = await hl.validateMarket();
  assert.equal(ok.assetId, 110002);
  assert.equal(ok.markPx, 150);

  const wrong = createHyperliquidClient(makeConfig({ PERP_ASSET_ID: "110003" }), {
    fetchImpl: async () => ({
      ok: true,
      text: async () =>
        JSON.stringify([
          { universe: [{ name: "xyz:NVDA", szDecimals: 3 }] },
          [{ markPx: "150.0" }],
        ]),
    }),
  });
  await assert.rejects(() => wrong.validateMarket(), /PERP_ASSET_ID/);
});

test("runner: alerts after three failed orders in a row and still writes the heartbeat", async () => {
  const config = makeConfig({ DRY_RUN: "false", AGENT_PRIVATE_KEY: TEST_KEY });
  const state = makeState({ signedNotionalUsd: -800, leverageBps: 8000 });
  const placeIocOrder = async () => {
    throw new Error("exchange order error: Order could not immediately match");
  };
  const { runner, logs, fileStore } = makeHarness({ config, state, placeIocOrder });
  for (let i = 0; i < 2; i++) {
    const r = await runner.runCycle();
    assert.equal(r.status, "order-failed");
  }
  assert.ok(!logs.some((l) => l.event === "orders-failing"), "no alert for one or two");
  await runner.runCycle();
  assert.ok(logs.some((l) => l.event === "orders-failing" && l.level === "alert"));
  assert.equal(runner.consecutiveOrderFailures, 3);
  assert.ok(fileStore["heartbeat.json"].includes('"status": "order-failed"'));
  assert.equal(runner.daily.notionalUsd, 0, "failed orders spend no cap");
});

test("runner: a filled order resets the failure count", async () => {
  const config = makeConfig({ DRY_RUN: "false", AGENT_PRIVATE_KEY: TEST_KEY });
  const state = makeState({ signedNotionalUsd: -800, leverageBps: 8000 });
  let fail = true;
  const placeIocOrder = async (order) => {
    if (fail) throw new Error("no liquidity");
    return { status: "filled", filledSize: Number(order.size), avgPx: 150, oid: 1 };
  };
  const { runner } = makeHarness({ config, state, placeIocOrder });
  await runner.runCycle();
  await runner.runCycle();
  fail = false;
  await runner.runCycle();
  assert.equal(runner.consecutiveOrderFailures, 0);
});

test("runner: alerts on a NAV drop the stock move does not explain", async () => {
  const state = makeState();
  const { runner, logs } = makeHarness({ state });
  await runner.runCycle();
  // Stock flat, NAV per share down 2%: bad fills or a stolen key.
  state.navPerShare = 0.98;
  await runner.runCycle();
  assert.ok(logs.some((l) => l.event === "unexplained-nav-drop" && l.level === "alert"));
});

test("runner: no NAV alert when the stock move explains the drop", async () => {
  const state = makeState();
  const { runner, logs } = makeHarness({ state });
  await runner.runCycle();
  // Stock +3%, token -3% at 1x: tracking as designed.
  state.markPx = 150 * 1.03;
  state.navPerShare = 0.97;
  await runner.runCycle();
  assert.ok(!logs.some((l) => l.event === "unexplained-nav-drop"));
});

test("runner: a queue a hair short of its gross is paid, since the contract keeps the closing fee", async () => {
  // Week simulation, 20 Dec 2026: in a token everyone had left, a $1.20 sale waited
  // 23 hours. Idle cash was $1.199349 against a queued gross of $1.199350. The contract
  // pays the gross less its 0.05% closing fee, so that cash covered the sale.
  const state = makeState({ idleUsd: 1.199349, queuedGrossUsd: 1.19935, navUsd: 2.35, perpAccountValueUsd: 1.15, signedNotionalUsd: -2.49 });
  const { runner, calls } = makeHarness({ state });
  await runner.runCycle();
  assert.ok(callNames(calls).includes("processRedemptions"));
});
