// Environment parsing and validation. Fail closed: anything ambiguous
// throws at startup, dry-run is the default, and mainnet needs two explicit
// opt-ins. The agent private key is read here and never logged; use
// redactedConfig() for anything that reaches a log line.

import { readFileSync } from "node:fs";
import { privateKeyToAccount } from "viem/accounts";

export const NETWORK_DEFAULTS = Object.freeze({
  testnet: {
    chainId: 998,
    rpcUrl: "https://rpc.hyperliquid-testnet.xyz/evm",
    hlApiUrl: "https://api.hyperliquid-testnet.xyz",
    agentSource: "b", // Hyperliquid L1 signing: "a" mainnet, "b" testnet
  },
  mainnet: {
    chainId: 999,
    rpcUrl: "https://rpc.hyperliquid.xyz/evm",
    hlApiUrl: "https://api.hyperliquid.xyz",
    agentSource: "a",
  },
});

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const PRIVATE_KEY_RE = /^0x[0-9a-fA-F]{64}$/;

function fail(name, message) {
  throw new Error(`config ${name}: ${message}`);
}

function parseNumber(env, name, { def, min, max, integer = false }) {
  const raw = env[name];
  if (raw === undefined || raw === "") {
    if (def === undefined) fail(name, "is required");
    return def;
  }
  const n = Number(raw);
  if (!Number.isFinite(n)) fail(name, `must be a number, got ${JSON.stringify(raw)}`);
  if (integer && !Number.isInteger(n)) fail(name, `must be an integer, got ${raw}`);
  if (min !== undefined && n < min) fail(name, `must be >= ${min}, got ${n}`);
  if (max !== undefined && n > max) fail(name, `must be <= ${max}, got ${n}`);
  return n;
}

function parseBoolStrict(env, name, def) {
  const raw = env[name];
  if (raw === undefined || raw === "") return def;
  const v = raw.trim().toLowerCase();
  if (v === "true") return true;
  if (v === "false") return false;
  fail(name, `must be "true" or "false", got ${JSON.stringify(raw)}`);
}

/**
 * Parse a minimal .env file body (KEY=value lines, # comments, optional
 * quotes). Existing process env wins over file values in index.mjs.
 */
export function parseEnvFile(text) {
  const out = {};
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

/**
 * Load and validate runner config from an env-like object.
 * @param {Record<string,string|undefined>} [env]
 * @param {{readFile?: (path:string)=>string}} [deps] injectable for tests
 */
export function loadConfig(env = process.env, deps = {}) {
  const readFile = deps.readFile ?? ((p) => readFileSync(p, "utf8"));

  const network = (env.NETWORK ?? "testnet").trim().toLowerCase();
  if (network !== "testnet" && network !== "mainnet") {
    fail("NETWORK", `must be "testnet" or "mainnet", got ${JSON.stringify(env.NETWORK)}`);
  }
  const defaults = NETWORK_DEFAULTS[network];

  // Dry-run unless DRY_RUN is exactly "false". "0", "no", "" all stay dry.
  const dryRun = (env.DRY_RUN ?? "").trim().toLowerCase() !== "false";

  if (network === "mainnet") {
    if (env.ALLOW_MAINNET !== "I_UNDERSTAND_MAINNET") {
      fail("ALLOW_MAINNET", 'mainnet requires ALLOW_MAINNET=I_UNDERSTAND_MAINNET');
    }
    if (dryRun) {
      fail("DRY_RUN", "mainnet requires DRY_RUN=false set explicitly (no silent mainnet)");
    }
  }

  const tokenAddress = (env.TOKEN_ADDRESS ?? "").trim();
  if (!ADDRESS_RE.test(tokenAddress)) {
    fail("TOKEN_ADDRESS", "must be a 0x-prefixed 20-byte address");
  }

  // Agent key: env or file. Required live; optional in dry-run (reads only).
  let agentPrivateKey = (env.AGENT_PRIVATE_KEY ?? "").trim();
  if (!agentPrivateKey && env.AGENT_KEY_FILE) {
    try {
      agentPrivateKey = readFile(env.AGENT_KEY_FILE.trim()).trim();
    } catch {
      fail("AGENT_KEY_FILE", `cannot read ${env.AGENT_KEY_FILE}`);
    }
  }
  if (agentPrivateKey && !PRIVATE_KEY_RE.test(agentPrivateKey)) {
    fail("AGENT_PRIVATE_KEY", "must be 0x followed by 64 hex characters");
  }
  if (!dryRun && !agentPrivateKey) {
    fail("AGENT_PRIVATE_KEY", "required when DRY_RUN=false (or set AGENT_KEY_FILE)");
  }
  const agentAddress = agentPrivateKey
    ? privateKeyToAccount(agentPrivateKey).address
    : null;

  const coin = (env.COIN ?? "").trim();
  if (!coin) fail("COIN", 'is required, e.g. "xyz:NVDA"');
  const dexName = coin.includes(":") ? coin.split(":")[0] : "";

  const perpDexIndex = parseNumber(env, "PERP_DEX_INDEX", { integer: true, min: 0 });
  const perpAssetId = parseNumber(env, "PERP_ASSET_ID", { integer: true, min: 0 });
  const szDecimals = parseNumber(env, "SZ_DECIMALS", { integer: true, min: 0, max: 8 });

  // Builder-dex asset ids are 100000 + dexIndex*10000 + indexInMeta; the
  // precompile read index is dexIndex*10000 + indexInMeta (xyz NVDA: asset
  // 110002, read index 10002). Main-dex assets are just the meta index.
  // Cross-check so a swapped pair fails at startup, not at order time.
  let indexInMeta;
  let perpReadIndex;
  if (dexName) {
    indexInMeta = perpAssetId - 100000 - perpDexIndex * 10000;
    if (indexInMeta < 0 || indexInMeta >= 10000) {
      fail(
        "PERP_ASSET_ID",
        `${perpAssetId} is inconsistent with builder dex index ${perpDexIndex} ` +
          `(expected 100000 + ${perpDexIndex}*10000 + indexInMeta)`,
      );
    }
    perpReadIndex = perpDexIndex * 10000 + indexInMeta;
  } else {
    if (perpDexIndex !== 0) fail("PERP_DEX_INDEX", "must be 0 for a main-dex coin (no prefix)");
    indexInMeta = perpAssetId;
    perpReadIndex = perpAssetId;
  }
  if (env.PERP_READ_INDEX !== undefined && env.PERP_READ_INDEX !== "") {
    const given = parseNumber(env, "PERP_READ_INDEX", { integer: true, min: 0 });
    if (given !== perpReadIndex) {
      fail("PERP_READ_INDEX", `${given} does not match derived read index ${perpReadIndex}`);
    }
  }

  const rpcUrl = (env.RPC_URL ?? defaults.rpcUrl).trim();
  const hlApiUrl = (env.HL_API_URL ?? defaults.hlApiUrl).replace(/\/+$/, "");
  for (const [name, url] of [["RPC_URL", rpcUrl], ["HL_API_URL", hlApiUrl]]) {
    try {
      new URL(url);
    } catch {
      fail(name, `must be a valid URL, got ${JSON.stringify(url)}`);
    }
  }
  let alertWebhookUrl = (env.ALERT_WEBHOOK_URL ?? "").trim() || null;
  if (alertWebhookUrl) {
    try {
      new URL(alertWebhookUrl);
    } catch {
      fail("ALERT_WEBHOOK_URL", "must be a valid URL");
    }
  }

  const config = {
    network,
    dryRun,
    chainId: parseNumber(env, "CHAIN_ID", { def: defaults.chainId, integer: true, min: 1 }),
    agentSource: defaults.agentSource,
    tokenAddress,
    agentPrivateKey: agentPrivateKey || null,
    agentAddress,
    rpcUrl,
    hlApiUrl,
    coin,
    dexName,
    perpDexIndex,
    perpAssetId,
    perpReadIndex,
    indexInMeta,
    szDecimals,
    maxTradeUsd: parseNumber(env, "MAX_TRADE_USD", { def: 1000, min: 10 }),
    // Daily trading limit, tied to the fund's size: a share of NAV (40000 = 4x NAV a
    // day; the busiest day in the 19 Dec simulated week traded 2.2x NAV), never below
    // the floor so a small fund can still hedge, and never above the optional ceiling
    // (0 = none). A fixed $5,000 left a busy token unhedged for hours and would be
    // 0.5% of a $1M fund.
    maxDailyNotionalBps: parseNumber(env, "MAX_DAILY_NOTIONAL_BPS", { def: 40000, min: 100, max: 1_000_000 }),
    minDailyNotionalUsd: parseNumber(env, "MIN_DAILY_NOTIONAL_USD", { def: 5000, min: 10 }),
    maxDailyNotionalUsd: parseNumber(env, "MAX_DAILY_NOTIONAL_USD", { def: 0, min: 0 }),
    pollSeconds: parseNumber(env, "POLL_SECONDS", { def: 30, min: 5 }),
    slippageBps: parseNumber(env, "SLIPPAGE_BPS", { def: 15, min: 0, max: 500 }),
    bandLowBps: parseNumber(env, "BAND_LOW_BPS", { def: 9000, min: 1, max: 10000 }),
    bandHighBps: parseNumber(env, "BAND_HIGH_BPS", { def: 11100, min: 10000 }),
    cashTargetBps: parseNumber(env, "CASH_TARGET_BPS", { def: 1000, min: 0, max: 10000 }),
    cashToleranceBps: parseNumber(env, "CASH_TOLERANCE_BPS", { def: 200, min: 0 }),
    bigHedgeUsd: parseNumber(env, "BIG_HEDGE_USD", { def: 10, min: 0 }),
    processRedemptionsN: parseNumber(env, "PROCESS_REDEMPTIONS_N", {
      def: 64,
      integer: true,
      min: 1,
      max: 256,
    }),
    tripBreakerOnLeverage: parseBoolStrict(env, "TRIP_BREAKER_ON_LEVERAGE", false),
    // Alert when NAV per share falls this far between two cycles beyond what the
    // mark explains: the sign of bad fills, a stolen agent key or a reader fault.
    navDropAlertBps: parseNumber(env, "NAV_DROP_ALERT_BPS", { def: 50, min: 1, max: 5000 }),
    // Alert after this many order failures in a row (thin books, rejected IOCs).
    orderFailAlertCount: parseNumber(env, "ORDER_FAIL_ALERT_COUNT", { def: 3, integer: true, min: 1 }),
    // A money move that changed no balance twice in a row is not retried for this many
    // cycles (Hyperliquid rejects some actions without an error on HyperEVM).
    failedMoveBackoffCycles: parseNumber(env, "FAILED_MOVE_BACKOFF_CYCLES", { def: 10, integer: true, min: 1 }),
    killSwitchFile: (env.KILL_SWITCH_FILE ?? "kill-switch").trim(),
    heartbeatFile: (env.HEARTBEAT_FILE ?? "heartbeat.json").trim(),
    stateFile: (env.STATE_FILE ?? "runner-state.json").trim(),
    alertWebhookUrl,
  };
  if (config.bandLowBps >= config.bandHighBps) fail("BAND_LOW_BPS", "must be below BAND_HIGH_BPS");
  return Object.freeze(config);
}

/** Config copy safe to log: no key material, ever. */
export function redactedConfig(config) {
  const { agentPrivateKey, ...rest } = config;
  return { ...rest, agentPrivateKey: agentPrivateKey ? "[set]" : null };
}
