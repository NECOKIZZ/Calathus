// One-cycle orchestration for the agent runner.
//
// Cycle: kill switch -> read state -> frozen/not-seeded wait -> breaker and
// tracking watch -> queue payout or one cash move -> hedge -> checkpoint ->
// queue payout -> heartbeat file. At most one money move per cycle: every
// move freezes the token while it settles, and a runner that keeps moving
// money keeps the token frozen.
//
// Dry-run prints intended actions and sends nothing: contract writes and
// exchange orders short-circuit inside their clients, and this module never
// records dry-run trades against the daily cap.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import {
  planHedge,
  planCash,
  resetDue,
  heartbeatDue,
  checkpointInRange,
  DEFAULTS,
} from "./planner.mjs";
import { redactedConfig } from "./config.mjs";

const MONEY_MOVES = new Set(["bridgeToCore", "bridgeToEvm", "moveToPerp", "moveToSpot"]);

/**
 * @param {object} deps
 * @param {object} deps.config validated config from loadConfig()
 * @param {object} deps.contract createContractClient() result (or a mock)
 * @param {object} deps.hyperliquid createHyperliquidClient() result (or a mock)
 * @param {(line:object)=>void} [deps.logger] structured JSON log sink
 * @param {()=>number} [deps.nowFn] epoch ms
 * @param {(path:string)=>boolean} [deps.fileExists]
 * @param {(path:string)=>string} [deps.readFile]
 * @param {(path:string,body:string)=>void} [deps.writeFile]
 * @param {typeof fetch} [deps.fetchImpl] alert webhook
 * @param {(ms:number)=>Promise<void>} [deps.sleep]
 */
export function createRunner(deps) {
  const { config, contract, hyperliquid } = deps;
  const nowFn = deps.nowFn ?? (() => Date.now());
  const fileExists = deps.fileExists ?? existsSync;
  const readFile = deps.readFile ?? ((p) => readFileSync(p, "utf8"));
  const writeFile = deps.writeFile ?? ((p, body) => writeFileSync(p, body));
  const fetchImpl = deps.fetchImpl ?? fetch;
  const sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const logger =
    deps.logger ??
    ((line) => process.stdout.write(`${JSON.stringify(line)}\n`));

  let stopped = false;
  let daily = loadDaily();
  // Orders that failed in a row; an alert goes out every orderFailAlertCount.
  let consecutiveOrderFailures = 0;
  // Last non-frozen reading, for the unexplained NAV drop check.
  let lastSeen = null;
  // When the token went frozen, and whether that has been alerted. A freeze now lasts
  // until a bridge lands; one that hasn't landed in 30 minutes needs a person (the
  // guardian can write it off after an hour).
  let frozenSinceMs = null;
  let frozenAlerted = false;
  // The last money move, to check next cycle that it changed a balance. A CoreWriter
  // action that Hyperliquid rejects doesn't revert on HyperEVM, so without this check
  // the runner would send the same failing move every cycle (19 Dec finding 10).
  let lastMove = null;
  const noEffect = new Map(); // step -> moves in a row that changed nothing
  const skipUntil = new Map(); // step -> cycle number before which it is not retried
  let cycleNo = 0;

  /** Did the last move show up? Spot USDC changes only through the token's own moves. */
  function checkLastMove(state) {
    if (!lastMove) return;
    const m = lastMove;
    lastMove = null;
    const moved =
      m.step === "bridgeToEvm" ? state.idleUsd - m.idleUsd
        : m.step === "moveToSpot" || m.step === "bridgeToCore" ? state.spotUsdcUsd - m.spotUsdcUsd
          : m.spotUsdcUsd - state.spotUsdcUsd; // moveToPerp
    if (moved >= m.usd * 0.5) {
      noEffect.delete(m.step);
      return;
    }
    const n = (noEffect.get(m.step) ?? 0) + 1;
    noEffect.set(m.step, n);
    log("warn", "money-move-no-effect", { step: m.step, usd: round2(m.usd), moved: round2(moved), inARow: n });
    if (n >= 2) {
      skipUntil.set(m.step, cycleNo + config.failedMoveBackoffCycles);
      alert("money-move-failing", {
        step: m.step,
        usd: round2(m.usd),
        inARow: n,
        note: "Hyperliquid rejected the move without an error (check margin or balance); not retrying it for a while",
      });
    }
  }

  function log(level, event, fields = {}) {
    logger({
      ts: new Date(nowFn()).toISOString(),
      level,
      event,
      network: config.network,
      dryRun: config.dryRun,
      coin: config.coin,
      ...fields,
    });
  }

  async function alert(event, fields = {}) {
    log("alert", event, fields);
    if (!config.alertWebhookUrl) return;
    try {
      await fetchImpl(config.alertWebhookUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ event, coin: config.coin, network: config.network, ...fields }),
      });
    } catch (err) {
      log("warn", "alert-webhook-failed", { error: String(err?.message ?? err) });
    }
  }

  function utcDay(ms) {
    return new Date(ms).toISOString().slice(0, 10);
  }

  function loadDaily() {
    try {
      if (fileExists(config.stateFile)) {
        const parsed = JSON.parse(readFile(config.stateFile));
        if (parsed && typeof parsed.notionalUsd === "number") return parsed;
      }
    } catch {
      // Corrupt state file: start fresh but say so. The per-trade cap still
      // bounds any single order.
      log("warn", "state-file-unreadable", { stateFile: config.stateFile });
    }
    return { day: utcDay(nowFn()), notionalUsd: 0, trades: 0 };
  }

  // Last cap worked out, for the heartbeat and alerts.
  let lastDailyCapUsd = dailyCapUsd(0);

  /** The day's trading limit for a fund of this size (see config.maxDailyNotionalBps). */
  function dailyCapUsd(navUsd) {
    const byNav = Math.max(0, navUsd) * (config.maxDailyNotionalBps ?? 0) / 10000;
    let cap = Math.max(config.minDailyNotionalUsd ?? 0, byNav);
    if (config.maxDailyNotionalUsd > 0) cap = Math.min(cap, config.maxDailyNotionalUsd);
    return cap;
  }

  function rollDaily() {
    const today = utcDay(nowFn());
    if (daily.day !== today) daily = { day: today, notionalUsd: 0, trades: 0 };
  }

  function dailyRemainingUsd(navUsd = 0) {
    rollDaily();
    lastDailyCapUsd = dailyCapUsd(navUsd);
    return Math.max(0, lastDailyCapUsd - daily.notionalUsd);
  }

  function recordTrade(notionalUsd) {
    if (config.dryRun) return; // dry-run sends nothing and spends no cap
    rollDaily(); // roll the day if needed; never reset the NAV-based cap to the floor
    daily.notionalUsd += notionalUsd;
    daily.trades += 1;
    try {
      writeFile(config.stateFile, `${JSON.stringify(daily, null, 2)}\n`);
    } catch (err) {
      log("warn", "state-file-write-failed", { error: String(err?.message ?? err) });
    }
  }

  function writeHeartbeat(status, state) {
    // Report the cap for the fund's actual size, even on early-exit cycles.
    if (state?.navUsd != null) dailyRemainingUsd(state.navUsd);
    else rollDaily();
    const body = {
      ts: new Date(nowFn()).toISOString(),
      status,
      network: config.network,
      dryRun: config.dryRun,
      coin: config.coin,
      tokenAddress: config.tokenAddress,
      agentAddress: config.agentAddress,
      navUsd: state?.navUsd ?? null,
      leverageBps: state?.leverageBps ?? null,
      breakerTripped: state?.breakerTripped ?? null,
      lastCheckpointAt: state?.lastCheckpointAt ?? null,
      dailyNotionalUsd: daily.notionalUsd,
      dailyCapUsd: lastDailyCapUsd,
    };
    try {
      writeFile(config.heartbeatFile, `${JSON.stringify(body, null, 2)}\n`);
    } catch (err) {
      log("warn", "heartbeat-write-failed", { error: String(err?.message ?? err) });
    }
  }

  /**
   * Startup validation, fail closed: market config against Hyperliquid meta,
   * market config against the token's immutables, and (live) that the agent
   * address is an approved operator. Reads only; safe in dry-run.
   */
  async function startup() {
    log("info", "startup", { config: redactedConfig(config) });
    const market = await hyperliquid.validateMarket();
    log("info", "market-validated", market);
    const onChain = await contract.validateOnChainConfig();
    log("info", "contract-config-validated", onChain);
    const state = await contract.readState();
    if (!config.dryRun) {
      if (state.isOperator !== true) {
        throw new Error(
          `agent ${config.agentAddress} is not an operator on ${config.tokenAddress}; ` +
            "guardian must setAgent(slot, agent) first",
        );
      }
    } else if (config.agentAddress && state.isOperator !== true) {
      log("warn", "agent-not-operator-yet", { agentAddress: config.agentAddress });
    }
    log("info", "startup-state", summarize(state));
    return { market, onChain, state };
  }

  function summarize(state) {
    return {
      navUsd: round2(state.navUsd),
      idleUsd: round2(state.idleUsd),
      spotUsdcUsd: round2(state.spotUsdcUsd),
      perpAccountValueUsd: round2(state.perpAccountValueUsd),
      signedNotionalUsd: round2(state.signedNotionalUsd),
      markPx: state.markPx,
      leverageBps: state.leverageBps,
      queuedGrossUsd: state.queuedGrossUsd === null ? null : round2(state.queuedGrossUsd),
      isFrozen: state.isFrozen,
      seeded: state.seeded,
      breakerTripped: state.breakerTripped,
      rebalanceDue: state.rebalanceDue,
      trackingGapBps: state.trackingGapBps,
      lastCheckpointAt: state.lastCheckpointAt,
      lastResetDay: state.lastResetDay,
    };
  }

  async function maybeCheckpoint(state, { tradedNotionalUsd = 0, estimatedLeverageBps }) {
    const now = nowFn();
    const reset = resetDue(now, state.lastResetDay);
    const heartbeat = heartbeatDue(state.lastCheckpointAt, now, estimatedLeverageBps, state.navUsd);
    const bigHedge = tradedNotionalUsd >= config.bigHedgeUsd;
    const inRange = checkpointInRange(estimatedLeverageBps, state.navUsd);
    if (!inRange) return { checkpointed: false, reason: "leverage-out-of-checkpoint-range" };
    if (!reset && !bigHedge && heartbeat.level === "ok") {
      return { checkpointed: false, reason: "not-due" };
    }
    try {
      const result = await contract.checkpoint();
      log("info", config.dryRun ? "dry-run-checkpoint" : "checkpoint", {
        reset,
        bigHedge,
        heartbeatLevel: heartbeat.level,
        result: result.status,
        hash: result.hash ?? null,
      });
      return { checkpointed: true, reset };
    } catch (err) {
      // Fill lag or partial fill can leave leverage outside 0.99-1.01 on
      // chain; the reset stays due and the next cycle retries.
      log("warn", "checkpoint-failed", { error: String(err?.shortMessage ?? err?.message ?? err) });
      return { checkpointed: false, reason: "checkpoint-reverted" };
    }
  }

  async function runCycle() {
    // Kill switch first, before any read or action.
    if (fileExists(config.killSwitchFile)) {
      await alert("kill-switch-active", { killSwitchFile: config.killSwitchFile });
      writeHeartbeat("halted-kill-switch", null);
      return { status: "halted-kill-switch", actions: [] };
    }

    let state = await contract.readState();
    const actions = [];
    log("info", "cycle-state", summarize(state));

    if (!state.seeded) {
      log("warn", "not-seeded", {});
      writeHeartbeat("not-seeded", state);
      return { status: "not-seeded", actions, state: summarize(state) };
    }
    if (state.isFrozen) {
      // A money move is settling or a bridge has not landed yet; the token counts the
      // money in flight, but no moves, no trades and no checkpoint until it lands.
      if (frozenSinceMs === null) frozenSinceMs = nowFn();
      const frozenMinutes = (nowFn() - frozenSinceMs) / 60000;
      if (frozenMinutes >= 30 && !frozenAlerted) {
        frozenAlerted = true;
        await alert("bridge-not-landed", {
          frozenMinutes: Math.round(frozenMinutes),
          note: "a bridge has not landed in 30 minutes; check Core, and the guardian can writeOffBridge() after an hour",
        });
      }
      log("info", "frozen-wait", { frozenMinutes: Math.round(frozenMinutes) });
      writeHeartbeat("frozen", state);
      return { status: "frozen", actions, state: summarize(state) };
    }

    frozenSinceMs = null;
    frozenAlerted = false;
    cycleNo += 1;
    checkLastMove(state);

    // Fill buys that waited while money was moving between the chains, at today's
    // NAV, before anything else moves money and freezes the token again.
    if ((state.queuedMintUsd ?? 0) > 0) {
      try {
        const result = await contract.processMints(config.processRedemptionsN);
        actions.push({ action: "processMints", result: result.status });
        log("info", config.dryRun ? "dry-run-process-mints" : "process-mints", {
          queuedMintUsd: round2(state.queuedMintUsd),
          hash: result.hash ?? null,
        });
        if (!config.dryRun) state = await contract.readState();
      } catch (err) {
        log("warn", "process-mints-failed", { error: String(err?.shortMessage ?? err?.message ?? err) });
      }
    }

    // Unexplained NAV drop. The agent key cannot withdraw, but it can trade at bad
    // prices (into someone's resting orders on a thin book) if it is stolen, and
    // the runner's own caps do not bind a thief. That shows up as NAV per share
    // falling more than the mark explains: token return + mark return x leverage
    // should be about zero for a -1x token. Alert so the guardian can revoke.
    if (lastSeen && state.navPerShare !== null && lastSeen.navPerShare > 0 && lastSeen.markPx > 0) {
      const tokenRet = state.navPerShare / lastSeen.navPerShare - 1;
      const markRet = state.markPx / lastSeen.markPx - 1;
      const unexplainedBps = (tokenRet + markRet * (lastSeen.leverageBps / 10000)) * 10000;
      if (unexplainedBps < -config.navDropAlertBps) {
        await alert("unexplained-nav-drop", {
          unexplainedBps: Math.round(unexplainedBps),
          navPerShare: state.navPerShare,
          previousNavPerShare: lastSeen.navPerShare,
          note: "NAV fell more than the stock moved; check fills, and revoke the agent if unexpected",
        });
      }
    }
    if (state.navPerShare !== null) {
      lastSeen = { navPerShare: state.navPerShare, markPx: state.markPx, leverageBps: state.leverageBps };
    }

    // Breaker / tracking watch.
    const heartbeat = heartbeatDue(state.lastCheckpointAt, nowFn(), state.leverageBps, state.navUsd);
    if (heartbeat.level === "critical") {
      await alert("heartbeat-critical", {
        ageHours: heartbeat.ageHours,
        note: "no checkpoint for >26h; mints are paused on chain",
      });
    } else if (heartbeat.level === "warn") {
      log("warn", "heartbeat-warn", { ageHours: heartbeat.ageHours });
    }
    if (state.trackingGapBps !== null && Math.abs(state.trackingGapBps) > 50) {
      await alert("tracking-gap-breaker-range", { trackingGapBps: state.trackingGapBps });
    } else if (state.trackingGapBps !== null && Math.abs(state.trackingGapBps) > 25) {
      log("warn", "tracking-gap-warn", { trackingGapBps: state.trackingGapBps });
    }
    if (state.breakerTripped) {
      await alert("breaker-tripped", { leverageBps: state.leverageBps });
    } else if (
      config.tripBreakerOnLeverage &&
      state.leverageBps > DEFAULTS.breakerBps
    ) {
      const result = await contract.tripBreaker();
      actions.push({ action: "tripBreaker", result: result.status });
      log("warn", config.dryRun ? "dry-run-trip-breaker" : "trip-breaker", {
        leverageBps: state.leverageBps,
      });
    }

    let queuedGrossUsd = state.queuedGrossUsd ?? 0;

    // Pay the queue from the head as soon as cash covers an entry ($10 minimum),
    // not only once it covers the whole queue: waiting for every last cent of the
    // queue could leave all of it unpaid. A seller's last share or more can queue
    // under $10 (redeemUpTo), so a smaller queue is paid once cash covers all of it. Then read again and plan cash for the rest.
    // If the reading still shows the whole queue covered (nothing changed, for
    // example a dry run), skip cash planning this cycle as before.
    let cashPlan = null;
    // The contract pays a queued sale its gross less the 0.05% closing fee it keeps, so
    // cash that falls a hair short of the gross can still pay the whole queue.
    const queueCashUsd = queuedGrossUsd * (1 - DEFAULTS.closingFeeBps / 10000);
    if (queuedGrossUsd > 0 && state.idleUsd >= Math.min(DEFAULTS.minQueuePayUsd, queueCashUsd)) {
      // It can revert for a reason the hedge doesn't share (the mark more than 3% from
      // spot pauses trades at NAV): log it and carry on, so the round still hedges.
      try {
        const result = await contract.processRedemptions(config.processRedemptionsN);
        actions.push({ action: "processRedemptions", result: result.status });
        log("info", config.dryRun ? "dry-run-process-redemptions" : "process-redemptions", {
          queuedGrossUsd: round2(queuedGrossUsd),
          idleUsd: round2(state.idleUsd),
          hash: result.hash ?? null,
        });
        if (!config.dryRun) {
          state = await contract.readState();
          queuedGrossUsd = state.queuedGrossUsd ?? 0;
        }
      } catch (err) {
        log("warn", "process-redemptions-failed", { error: String(err?.shortMessage ?? err?.message ?? err) });
      }
    }
    const queuePayable = queuedGrossUsd > 0 && state.idleUsd >= queuedGrossUsd;
    if (!queuePayable) {
      cashPlan = planCash({
        navUsd: state.navUsd,
        idleUsd: state.idleUsd,
        spotUsdcUsd: state.spotUsdcUsd,
        perpAccountValueUsd: state.perpAccountValueUsd,
        signedNotionalUsd: state.signedNotionalUsd,
        queuedGrossUsd,
        cashTargetBps: config.cashTargetBps,
        toleranceBps: config.cashToleranceBps,
      });
      if (cashPlan.steps.length > 0 && (skipUntil.get(cashPlan.steps[0].action) ?? 0) > cycleNo) {
        log("warn", "money-move-skipped", { step: cashPlan.steps[0].action, usd: round2(cashPlan.steps[0].usd), reason: "changed nothing twice in a row" });
      } else if (cashPlan.steps.length > 0) {
        const step = cashPlan.steps[0]; // one money move per cycle, then freeze
        if (!MONEY_MOVES.has(step.action)) throw new Error(`unknown cash step ${step.action}`);
        let result;
        try {
          result = await contract[step.action](step.usd);
        } catch (err) {
          // A failed money move must not stop the cycle: the hedge and checkpoint below
          // still run, so the token stays hedged while the move is retried next cycle.
          log("warn", "cash-move-failed", { step: step.action, usd: round2(step.usd), error: String(err?.shortMessage ?? err?.message ?? err) });
          actions.push({ action: step.action, usd: round2(step.usd), result: "failed" });
          result = null;
        }
        if (result) {
          actions.push({ action: step.action, usd: round2(step.usd), result: result.status });
          if (!config.dryRun) lastMove = { step: step.action, usd: step.usd, spotUsdcUsd: state.spotUsdcUsd, idleUsd: state.idleUsd };
          log("info", config.dryRun ? "dry-run-cash-move" : "cash-move", {
            step: step.action,
            usd: round2(step.usd),
            reason: step.reason,
            direction: cashPlan.direction,
            queuePriority: cashPlan.queuePriority,
            plannedSteps: cashPlan.steps.map((s) => s.action),
            hash: result.hash ?? null,
          });
          if (cashPlan.shortfallUsd > 0) {
            await alert("cash-refill-shortfall", { shortfallUsd: round2(cashPlan.shortfallUsd) });
          }
          writeHeartbeat("cash-move", state);
          return { status: "cash-move", actions, cashPlan, state: summarize(state) };
        }
      }
      if (cashPlan.queuePriority && cashPlan.shortfallUsd > 0) {
        await alert("queue-refill-blocked", { shortfallUsd: round2(cashPlan.shortfallUsd) });
      }
    }

    // Hedge.
    const remaining = dailyRemainingUsd(state.navUsd);
    // Shares waiting in the queue are leaving: hedge only what stays, so the margin
    // the queue needs is not held by a short for money that is about to go.
    const hedgeNavUsd = Math.max(0, state.navUsd - queuedGrossUsd);
    const hedge = planHedge({
      navUsd: hedgeNavUsd,
      signedNotionalUsd: state.signedNotionalUsd,
      markPx: state.markPx,
      szDecimals: config.szDecimals,
      resetDue: resetDue(nowFn(), state.lastResetDay),
      bandLowBps: config.bandLowBps,
      bandHighBps: config.bandHighBps,
      maxTradeUsd: Math.min(config.maxTradeUsd, remaining),
      slippageBps: config.slippageBps,
    });

    let tradedNotionalUsd = 0;
    let estimatedLeverageBps = state.leverageBps;
    if (hedge.action === "trade") {
      if (remaining < DEFAULTS.minTradeUsd) {
        await alert("daily-cap-reached", { dailyCapUsd: round2(lastDailyCapUsd), navUsd: round2(state.navUsd) });
      } else {
        let order;
        try {
          order = await hyperliquid.placeIocOrder({
            assetId: config.perpAssetId,
            isBuy: hedge.side === "buy",
            price: hedge.price,
            size: hedge.size,
          });
        } catch (err) {
          // An IOC that finds no liquidity comes back as an error. One is routine on a
          // thin stock book; several in a row mean the token is drifting unhedged, so
          // alert instead of only logging, and still finish the cycle (heartbeat file).
          consecutiveOrderFailures += 1;
          log("warn", "order-failed", {
            consecutiveOrderFailures,
            error: String(err?.message ?? err),
          });
          if (consecutiveOrderFailures % config.orderFailAlertCount === 0) {
            await alert("orders-failing", {
              consecutiveOrderFailures,
              leverageBps: state.leverageBps,
              lastError: String(err?.message ?? err).slice(0, 200),
            });
          }
          actions.push({ action: "order", side: hedge.side, size: hedge.size, result: "failed" });
          writeHeartbeat("order-failed", state);
          return {
            status: "order-failed",
            actions,
            hedge: { action: hedge.action, reason: hedge.reason },
            state: summarize(state),
          };
        }
        if (order.status === "filled" && order.filledSize > 0) consecutiveOrderFailures = 0;
        else if (order.status !== "dry-run") consecutiveOrderFailures += 1;
        const filledNotional =
          order.status === "filled" && order.avgPx
            ? order.filledSize * order.avgPx
            : hedge.notionalUsd; // conservative: count planned notional
        tradedNotionalUsd = filledNotional;
        recordTrade(filledNotional);
        const signedDelta = (hedge.side === "buy" ? 1 : -1) * filledNotional;
        const estimatedNotional = state.signedNotionalUsd + signedDelta;
        estimatedLeverageBps =
          state.navUsd > 0 ? (Math.abs(estimatedNotional) / state.navUsd) * 10000 : 0;
        actions.push({
          action: "order",
          side: hedge.side,
          size: hedge.size,
          price: hedge.price,
          notionalUsd: round2(hedge.notionalUsd),
          result: order.status,
        });
        log("info", config.dryRun ? "dry-run-order" : "order", {
          reason: hedge.reason,
          side: hedge.side,
          size: hedge.size,
          price: hedge.price,
          notionalUsd: round2(hedge.notionalUsd),
          capped: hedge.capped,
          orderStatus: order.status,
          filledSize: order.filledSize ?? null,
          avgPx: order.avgPx ?? null,
          oid: order.oid ?? null,
        });
        if (order.status === "resting") {
          await alert("ioc-order-resting", { oid: order.oid });
        }
      }
    } else {
      if (
        remaining < DEFAULTS.minTradeUsd &&
        (hedge.wrongSign || resetDue(nowFn(), state.lastResetDay) ||
          hedge.leverageBps < config.bandLowBps ||
          hedge.leverageBps > config.bandHighBps)
      ) {
        await alert("daily-cap-reached", { dailyCapUsd: round2(lastDailyCapUsd), navUsd: round2(state.navUsd) });
      }
      log("info", "hedge-hold", {
        reason: hedge.reason,
        leverageBps: Math.round(hedge.leverageBps),
        deltaUsd: round2(hedge.deltaUsd),
      });
    }

    // Checkpoint after a hedge that lands at ~1x, on the daily reset, or
    // when the heartbeat needs it. Also fires with no trade when already
    // at 1x at 21:00 UTC, which is what marks the reset done.
    const checkpoint = await maybeCheckpoint(state, {
      tradedNotionalUsd,
      estimatedLeverageBps,
    });
    if (checkpoint.checkpointed) actions.push({ action: "checkpoint" });

    writeHeartbeat("ok", state);
    return {
      status: "ok",
      actions,
      hedge: { action: hedge.action, reason: hedge.reason },
      checkpoint,
      state: summarize(state),
    };
  }

  async function runLoop({ once = false } = {}) {
    if (fileExists(config.killSwitchFile)) {
      // Halt before startup validation too: a kill switch must work even
      // when the network or config would fail validation.
      return runCycle();
    }
    await startup();
    for (;;) {
      try {
        const result = await runCycle();
        if (once) return result;
      } catch (err) {
        log("error", "cycle-failed", { error: String(err?.shortMessage ?? err?.message ?? err) });
        if (once) throw err;
      }
      if (stopped) return { status: "stopped" };
      await sleep(config.pollSeconds * 1000);
      if (stopped) return { status: "stopped" };
    }
  }

  return {
    startup,
    runCycle,
    runLoop,
    stop() {
      stopped = true;
    },
    get daily() {
      return { ...daily };
    },
    get consecutiveOrderFailures() {
      return consecutiveOrderFailures;
    },
  };
}

function round2(n) {
  return Math.round(n * 100) / 100;
}
