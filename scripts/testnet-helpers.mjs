// TESTNET ONLY. Runs the HyperEVM testnet helpers and keeps them running: a helper that exits (a
// crash, or the public RPC refusing it at start-up) is started again after a growing pause, and once a
// minute the price adapter is read. If a stock's price has been stale for STALE_ALERT_MIN minutes, the
// keeper is restarted and an alert is logged (and posted to ALERT_WEBHOOK, if set: any URL that takes
// a JSON body, such as a Discord or Slack incoming webhook). The alert repeats every ALERT_REPEAT_MIN
// minutes while prices stay stale, and also goes out when the watchdog itself can't read prices.
//
//   HELPERS=keeper,quoter  KEEPER_KEY=0x… [QUOTER_KEY=0x…] [ALERT_WEBHOOK=https://…]  node scripts/testnet-helpers.mjs
//
// Each helper reads its own key and settings from the environment, as when run alone:
//   keeper   scripts/testnet-keeper.mjs   KEEPER_KEY            (stock prices; the factory's HYPE price
//                                                               only if this key owns the factory)
//   quoter   scripts/testnet-quoter.mjs   QUOTER_KEY, SIZE_USD
// Any other entry in HELPERS is taken as a script path (absolute, or from the repo root). Every entry
// is checked before any starts. The RPC is HYPEREVM_TESTNET_RPC_URL, as for the helpers themselves.
// The process runs until it is stopped (or until RUN_FOR_MIN minutes, for a scheduled CI job).
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createPublicClient, http, parseAbi } from "viem";
import { createSupervisor, createWatchdog, envNumber, resolveHelpers } from "./lib/supervise.mjs";

const ROOT = new URL("../", import.meta.url);
const SCRIPTS = {
  keeper: "scripts/testnet-keeper.mjs",
  quoter: "scripts/testnet-quoter.mjs",
};
const env = process.env;
const STALE_ALERT_MIN = envNumber(env, "STALE_ALERT_MIN", 5, { min: 1 });
const ALERT_REPEAT_MIN = envNumber(env, "ALERT_REPEAT_MIN", 30, { min: 1 });
const RUN_FOR_MIN = envNumber(env, "RUN_FOR_MIN", 0);
const RPC = env.HYPEREVM_TESTNET_RPC_URL ?? "https://rpc.hyperliquid-testnet.xyz/evm";
const helpers = resolveHelpers(
  (env.HELPERS ?? "keeper").split(",").map((s) => s.trim()).filter(Boolean),
  SCRIPTS,
  (file) => existsSync(file.startsWith("/") ? file : new URL(file, ROOT)),
);
const keeper = helpers.find((h) => h.name === "keeper");

const log = (event, extra = {}) => console.log(JSON.stringify({ ts: new Date().toISOString(), event, ...extra }));

/** True once the alert is delivered (or there is no webhook, so the log line is the alert). */
async function alert(text) {
  log("alert", { text });
  const url = env.ALERT_WEBHOOK;
  if (!url) return true;
  try {
    // Discord reads `content`, Slack reads `text`: send both
    const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ content: text, text }), signal: AbortSignal.timeout(15_000) });
    if (res.ok) return true;
    log("alert-failed", { status: res.status });
  } catch (e) {
    log("alert-failed", { error: String(e).slice(0, 200) });
  }
  return false;
}

const sup = createSupervisor({
  log,
  launch: ({ name, file }) => {
    const child = spawn(process.execPath, [file], { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
    const tag = (s) => s.toString().split("\n").filter(Boolean).forEach((l) => console.log(`[${name}] ${l}`));
    child.stdout.on("data", tag);
    child.stderr.on("data", tag);
    return child;
  },
});

// ---- the watchdog: is every stock's price fresh, as the contracts see it?
const dep = JSON.parse(readFileSync(new URL("deployments/hyperevmTestnet.json", ROOT), "utf8"));
const adapter = dep.adapter;
const stocks = Object.entries(dep.markets ?? {}).map(([t, m]) => [t, m.token]);
const pub = createPublicClient({ transport: http(RPC, { retryCount: 4, retryDelay: 1500 }) });
const abi = parseAbi(["function priceOf(address token) view returns (uint256 usdWad, bool ok)"]);
const dog = createWatchdog({ staleAlertMin: STALE_ALERT_MIN, repeatMin: ALERT_REPEAT_MIN });
async function watch() {
  if (!adapter || !stocks.length) return;
  let stale = null;
  let error;
  try {
    const res = await Promise.all(stocks.map(([, token]) => pub.readContract({ address: adapter, abi, functionName: "priceOf", args: [token] })));
    stale = stocks.filter((_, i) => !res[i][1]).map(([t]) => t);
    if (stale.length) log("stale", { stocks: stale });
  } catch (e) {
    error = e?.shortMessage ?? e;
    log("watch-failed", { error: String(error).slice(0, 200) });
  }
  const d = dog.observe(stale, error);
  if (d.action !== "alert") return;
  const restart = d.restartKeeper && keeper;
  if (await alert(d.text + (restart ? " Restarting the keeper." : ""))) dog.sent();
  if (restart) sup.restart(keeper);
}

// stagger the starts so the public RPC doesn't refuse them all at once
const starts = helpers.map((h, i) => setTimeout(() => sup.start(h), i * 4000));
setInterval(watch, 60_000);
setTimeout(watch, 90_000);

function stop(why) {
  log("stopping", { why });
  starts.forEach(clearTimeout);
  sup.stop();
  setTimeout(() => process.exit(0), 3000);
}
process.on("SIGTERM", () => stop("SIGTERM"));
process.on("SIGINT", () => stop("SIGINT"));
if (RUN_FOR_MIN > 0) setTimeout(() => stop(`ran ${RUN_FOR_MIN} min`), RUN_FOR_MIN * 60_000);
log("helpers", { helpers: helpers.map((h) => h.name), staleAlertMin: STALE_ALERT_MIN, alertRepeatMin: ALERT_REPEAT_MIN, runForMin: RUN_FOR_MIN || null });
