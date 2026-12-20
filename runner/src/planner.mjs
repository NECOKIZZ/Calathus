// Pure planning logic for the agent runner. No I/O, no keys, no network:
// every function takes plain numbers (USD, not 6-decimal units) and returns a
// decision the runner can log, test, or execute.
//
// Duties, from the agent-model design note:
//   1. Keep the short at -1x NAV inside 0.90x-1.11x, netting buys against
//      sales (only the net delta versus NAV ever trades).
//   2. Keep HyperEVM cash near 10% of NAV, or enough to pay the redeem queue.
//   3. At 21:00 UTC trade back to 1.00x and checkpoint; checkpoint after big
//      hedges too. No checkpoint for 26h pauses mints on chain.

export const DEFAULTS = Object.freeze({
  bandLowBps: 9000, // 0.90x
  bandHighBps: 11100, // 1.11x
  checkpointLowBps: 9900, // contract checkpoints with the short within 1% of NAV...
  checkpointHighBps: 10100,
  checkpointMinGapUsd: 12, // ...or within $12 ($10 minimum order plus slack), whichever is wider
  breakerBps: 15000, // 1.5x
  minTradeUsd: 10, // Hyperliquid minimum order notional
  slippageBps: 15, // IOC limit price offset from mark
  cashTargetBps: 1000, // 10% of NAV idle on HyperEVM
  cashToleranceBps: 200, // of NAV; avoids a freeze-causing move every poll
  minMoveUsd: 5, // money moves freeze the token; skip dust
  minStepUsd: 0.01, // never plan a move under a cent: it can round to 0 units and revert Zero()
  minQueuePayUsd: 10, // the queue's $10 entry minimum: pay from the head once cash covers one
  closingFeeBps: 5, // the contract keeps 0.05% of a queued sale, so the queue needs that much less cash
  marginBufferBpsOfNotional: 2000, // keep >=20% of notional as perp margin
  heartbeatWarnHours: 20,
  heartbeatCriticalHours: 26,
});

/**
 * Format a price the Hyperliquid way: at most 5 significant figures and at
 * most (6 - szDecimals) decimal places for perps. Integer prices are always
 * allowed. Trailing zeros are stripped.
 * @param {number} price
 * @param {number} szDecimals
 * @returns {string}
 */
export function formatPrice(price, szDecimals) {
  if (!(price > 0) || !Number.isFinite(price)) throw new RangeError(`bad price ${price}`);
  const maxDecimals = Math.max(0, 6 - szDecimals);
  const magnitude = Math.floor(Math.log10(price)); // digits before point - 1
  const sigDecimals = Math.max(0, 5 - 1 - magnitude);
  const decimals = Math.min(maxDecimals, sigDecimals);
  let s = price.toFixed(decimals);
  if (s.includes(".")) s = s.replace(/0+$/, "").replace(/\.$/, "");
  return s;
}

/**
 * Format a size already rounded down to the szDecimals step.
 * @param {number} size
 * @param {number} szDecimals
 * @returns {string}
 */
export function formatSize(size, szDecimals) {
  let s = size.toFixed(szDecimals);
  if (s.includes(".")) s = s.replace(/0+$/, "").replace(/\.$/, "");
  return s === "" || s === "-0" ? "0" : s;
}

/** Round a size DOWN to the szDecimals step (never overshoot the target). */
export function floorToStep(size, szDecimals) {
  const factor = 10 ** szDecimals;
  // The epsilon guards float dust like 0.66 * 100 = 65.99999999999999.
  return Math.floor(size * factor + 1e-9) / factor;
}

/**
 * Decide the hedge trade.
 *
 * Target signed notional is -NAV. Buys and sales net into the current
 * notional, so only the net delta trades, and only when leverage is outside
 * the band, the position has the wrong sign, or the daily reset is due.
 *
 * @param {object} input
 * @param {number} input.navUsd total NAV in USD
 * @param {number} input.signedNotionalUsd current position notional (negative = short)
 * @param {number} input.markPx perp mark price
 * @param {number} input.szDecimals size decimals for the market
 * @param {boolean} [input.resetDue] 21:00 UTC reset not yet checkpointed today
 * @param {number} [input.bandLowBps]
 * @param {number} [input.bandHighBps]
 * @param {number} [input.minTradeUsd]
 * @param {number} [input.maxTradeUsd] per-trade cap (runner folds the daily cap in)
 * @param {number} [input.slippageBps]
 * @returns {{action:'trade'|'hold', reason:string, side?:'buy'|'sell',
 *   size?:string, sizeNumber?:number, price?:string, notionalUsd?:number,
 *   deltaUsd:number, targetNotionalUsd:number, leverageBps:number,
 *   wrongSign:boolean, capped:boolean}}
 */
export function planHedge(input) {
  const {
    navUsd,
    signedNotionalUsd,
    markPx,
    szDecimals,
    resetDue: reset = false,
    bandLowBps = DEFAULTS.bandLowBps,
    bandHighBps = DEFAULTS.bandHighBps,
    minTradeUsd = DEFAULTS.minTradeUsd,
    maxTradeUsd = Infinity,
    slippageBps = DEFAULTS.slippageBps,
  } = input;

  const targetNotionalUsd = -navUsd;
  const deltaUsd = targetNotionalUsd - signedNotionalUsd;
  // NAV to hedge can be zero while a short is still open: the whole token is queued to
  // leave. Then the short is closed (target 0), so its margin can pay the queue.
  const closing = navUsd === 0 && signedNotionalUsd < 0;
  const leverageBps = navUsd > 0 ? (Math.abs(signedNotionalUsd) / navUsd) * 10000 : closing ? Infinity : 0;
  const wrongSign = signedNotionalUsd > 0;
  const base = { deltaUsd, targetNotionalUsd, leverageBps, wrongSign, capped: false };

  if (!(navUsd > 0) && !closing) return { action: "hold", reason: "nav-zero", ...base };
  if (!(markPx > 0)) return { action: "hold", reason: "mark-missing", ...base };

  const outsideBand = leverageBps < bandLowBps || leverageBps > bandHighBps;
  if (!reset && !wrongSign && !outsideBand) {
    return { action: "hold", reason: "in-band", ...base };
  }
  if (Math.abs(deltaUsd) < minTradeUsd && !reset && !wrongSign) {
    // Outside the band on a small NAV, but Hyperliquid rejects < $10.
    return { action: "hold", reason: "below-min-trade", ...base };
  }

  let tradeDelta = deltaUsd;
  let capped = false;
  if (Math.abs(tradeDelta) > maxTradeUsd) {
    tradeDelta = Math.sign(tradeDelta) * maxTradeUsd;
    capped = true;
  }

  const sizeNumber = floorToStep(Math.abs(tradeDelta) / markPx, szDecimals);
  const notionalUsd = sizeNumber * markPx;
  if (sizeNumber <= 0 || notionalUsd < minTradeUsd) {
    return { action: "hold", reason: "below-min-after-rounding", ...base, capped };
  }

  const side = tradeDelta > 0 ? "buy" : "sell"; // buy covers part of the short
  const limitRaw = markPx * (1 + ((side === "buy" ? 1 : -1) * slippageBps) / 10000);
  const reason = wrongSign
    ? "wrong-sign"
    : reset
      ? "daily-reset"
      : leverageBps < bandLowBps
        ? "below-band"
        : "above-band";

  return {
    action: "trade",
    reason,
    side,
    size: formatSize(sizeNumber, szDecimals),
    sizeNumber,
    price: formatPrice(limitRaw, szDecimals),
    notionalUsd,
    deltaUsd,
    targetNotionalUsd,
    leverageBps,
    wrongSign,
    capped,
  };
}

/**
 * Decide cash moves between HyperEVM idle USDC, HyperCore spot and the perp
 * dex. Returns an ordered step list; the runner executes at most one money
 * move per cycle because each move freezes the token while it settles, then
 * replans from fresh reads. Steps never go both directions.
 *
 * Target idle = max(cashTargetBps of NAV, queued gross). A waiting queue
 * overrides the tolerance band: refill first, then processRedemptions.
 *
 * @param {object} input
 * @param {number} input.navUsd
 * @param {number} input.idleUsd USDC on HyperEVM available to holders
 * @param {number} input.spotUsdcUsd USDC on HyperCore spot
 * @param {number} input.perpAccountValueUsd perp dex account value
 * @param {number} [input.signedNotionalUsd] for the margin buffer bound
 * @param {number} [input.queuedGrossUsd] gross owed to the redeem queue
 * @param {number} [input.cashTargetBps]
 * @param {number} [input.toleranceBps] of NAV
 * @param {number} [input.minMoveUsd]
 * @param {number} [input.marginBufferUsd] explicit buffer; overrides the bps rule
 * @returns {{direction:'to-core'|'to-evm'|'none', targetIdleUsd:number,
 *   queuePriority:boolean, shortfallUsd:number,
 *   steps:Array<{action:string, usd:number, reason:string}>}}
 */
export function planCash(input) {
  const {
    navUsd,
    idleUsd,
    spotUsdcUsd = 0,
    perpAccountValueUsd = 0,
    signedNotionalUsd = 0,
    queuedGrossUsd = 0,
    cashTargetBps = DEFAULTS.cashTargetBps,
    toleranceBps = DEFAULTS.cashToleranceBps,
    minMoveUsd = DEFAULTS.minMoveUsd,
    marginBufferUsd,
  } = input;

  const targetIdleUsd = Math.max((navUsd * cashTargetBps) / 10000, queuedGrossUsd);
  const toleranceUsd = (navUsd * toleranceBps) / 10000;
  const queueWaiting = queuedGrossUsd > 0;
  const queuePriority = queueWaiting && idleUsd < queuedGrossUsd;
  const none = { direction: "none", targetIdleUsd, queuePriority, shortfallUsd: 0, steps: [] };

  if (!(navUsd > 0)) return { ...none, reason: "nav-zero" };

  // Excess cash: bridge to Core spot, then into perp margin after it settles.
  if (idleUsd > targetIdleUsd + toleranceUsd) {
    const excess = idleUsd - targetIdleUsd;
    if (excess < minMoveUsd) return { ...none, reason: "excess-below-min-move" };
    return {
      direction: "to-core",
      targetIdleUsd,
      queuePriority: false,
      shortfallUsd: 0,
      steps: [
        { action: "bridgeToCore", usd: excess, reason: "idle-above-target" },
        // Executed on a later cycle, after the bridge settles and the freeze
        // lifts; the runner replans, so this amount is advisory.
        { action: "moveToPerp", usd: excess + spotUsdcUsd, reason: "spot-to-margin" },
      ],
    };
  }

  // Idle cash inside the band, but spot USDC sitting idle belongs in margin.
  if (!queuePriority && idleUsd >= targetIdleUsd - toleranceUsd && spotUsdcUsd >= minMoveUsd) {
    return {
      direction: "to-core",
      targetIdleUsd,
      queuePriority: false,
      shortfallUsd: 0,
      steps: [{ action: "moveToPerp", usd: spotUsdcUsd, reason: "spot-to-margin" }],
    };
  }

  // Shortfall: refill idle. Queue priority ignores tolerance and min-move.
  const need = targetIdleUsd - idleUsd;
  if (need > toleranceUsd || queuePriority) {
    if (need < minMoveUsd && !queuePriority) return { ...none, reason: "need-below-min-move" };
    const buffer =
      marginBufferUsd ??
      (Math.abs(signedNotionalUsd) * DEFAULTS.marginBufferBpsOfNotional) / 10000;
    const perpAvailable = Math.max(0, perpAccountValueUsd - buffer);
    const steps = [];
    // Source order: perp -> spot first (bounded by the margin buffer), then
    // spot -> EVM. If spot already covers the need, skip the perp leg.
    // A leg under a cent is left out, and the bridge does not count on it. Such a leg
    // rounds to 0 on chain and reverts Zero(), and the next cycle would plan it again.
    // A queue short by less than a cent still waits for that cent, so the queue's
    // need is rounded up to a cent when there is a cent to move. Otherwise the plan
    // would be empty every cycle and the last seller would never be paid.
    const want = queuePriority ? Math.max(need, DEFAULTS.minStepUsd) : need;
    let fromPerp = Math.min(Math.max(0, want - spotUsdcUsd), perpAvailable);
    if (fromPerp < DEFAULTS.minStepUsd) fromPerp = 0;
    if (fromPerp > 0) {
      steps.push({ action: "moveToSpot", usd: fromPerp, reason: queuePriority ? "queue-refill" : "idle-below-target" });
    }
    let bridgeable = Math.min(want, spotUsdcUsd + fromPerp);
    if (bridgeable < DEFAULTS.minStepUsd) bridgeable = 0;
    if (bridgeable > 0) {
      steps.push({ action: "bridgeToEvm", usd: bridgeable, reason: queuePriority ? "queue-refill" : "idle-below-target" });
    }
    const shortfallUsd = Math.max(0, need - bridgeable);
    if (steps.length === 0) {
      return { direction: "none", targetIdleUsd, queuePriority, shortfallUsd, steps, reason: "no-source-cash" };
    }
    return { direction: "to-evm", targetIdleUsd, queuePriority, shortfallUsd, steps };
  }

  return { ...none, reason: "idle-in-band" };
}

/** Normalize a Date / epoch ms / epoch seconds input to epoch seconds. */
export function toEpochSeconds(now) {
  if (now instanceof Date) return Math.floor(now.getTime() / 1000);
  const n = Number(now);
  if (!Number.isFinite(n)) throw new TypeError(`bad time ${now}`);
  return n > 1e12 ? Math.floor(n / 1000) : Math.floor(n);
}

/**
 * Daily reset due: at/after 21:00 UTC and the contract's lastResetDay is not
 * today. lastResetDay is days since epoch, as stored on chain
 * (block.timestamp / 1 days).
 * @param {Date|number} now
 * @param {number} lastResetDay
 */
export function resetDue(now, lastResetDay) {
  const sec = toEpochSeconds(now);
  const day = Math.floor(sec / 86400);
  const secsOfDay = sec - day * 86400;
  return secsOfDay >= 21 * 3600 && Number(lastResetDay) !== day;
}

/**
 * True when the contract would accept a checkpoint: the short within
 * max(1% of NAV, $12) of NAV, the same rule as InverseToken._nearOneX. Without
 * NAV only the 1% window can be checked. The $12 floor exists because a small
 * token (a $100 seed) can never get within 1% with Hyperliquid's $10 minimum.
 * @param {number} leverageBps
 * @param {number} [navUsd]
 */
export function checkpointInRange(leverageBps, navUsd) {
  if (leverageBps >= DEFAULTS.checkpointLowBps && leverageBps <= DEFAULTS.checkpointHighBps) {
    return true;
  }
  if (!(navUsd > 0)) return false;
  const gapUsd = (Math.abs(leverageBps - 10000) / 10000) * navUsd;
  return gapUsd <= Math.max(navUsd / 100, DEFAULTS.checkpointMinGapUsd);
}

/**
 * Heartbeat status from the last on-chain checkpoint. Warn past 20h;
 * critical past 26h, when the contract pauses mints. A checkpoint is only
 * possible near 1x (see checkpointInRange), so `canCheckpoint` folds leverage
 * and NAV in when given.
 * @param {number} lastCheckpointAt epoch seconds (0 = never)
 * @param {Date|number} now
 * @param {number} [leverageBps]
 */
export function heartbeatDue(lastCheckpointAt, now, leverageBps, navUsd) {
  const nowSec = toEpochSeconds(now);
  const last = Number(lastCheckpointAt) || 0;
  const ageSeconds = last > 0 ? Math.max(0, nowSec - last) : Infinity;
  const ageHours = ageSeconds / 3600;
  const level =
    ageHours > DEFAULTS.heartbeatCriticalHours
      ? "critical"
      : ageHours > DEFAULTS.heartbeatWarnHours
        ? "warn"
        : "ok";
  return {
    level,
    ageSeconds: Number.isFinite(ageSeconds) ? ageSeconds : null,
    ageHours: Number.isFinite(ageHours) ? ageHours : null,
    mintsPausedRisk: level === "critical",
    canCheckpoint: leverageBps === undefined ? null : checkpointInRange(leverageBps, navUsd),
    shouldCheckpoint:
      level !== "ok" && (leverageBps === undefined || checkpointInRange(leverageBps, navUsd)),
  };
}
