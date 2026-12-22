// TESTNET ONLY. Runs the HyperEVM testnet helpers and keeps them running: a helper that exits (a
// crash, or the public RPC refusing it at start-up) is started again after a growing pause, and once a
// minute the price adapter is read. If a stock's price has been stale for STALE_ALERT_MIN minutes, the
// keeper is restarted and an alert is logged (and posted to ALERT_WEBHOOK, if set: any URL that takes
// a JSON body, such as a Discord or Slack incoming webhook).
//
//   HELPERS=keeper,quoter  KEEPER_KEY=0x… [QUOTER_KEY=0x…] [ALERT_WEBHOOK=https://…]  node scripts/testnet-helpers.mjs
//
// Each helper reads its own key and settings from the environment, as when run alone:
//   keeper   scripts/testnet-keeper.mjs   KEEPER_KEY            (prices, and the factory's HYPE price)
//   quoter   scripts/testnet-quoter.mjs   QUOTER_KEY, SIZE_USD
// Any other entry in HELPERS is taken as a script path (absolute, or from the repo root).
// The process runs until it is stopped (or until RUN_FOR_MIN minutes, for a scheduled CI job).
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createPublicClient, http, parseAbi } from "viem";

const ROOT = new URL("../", import.meta.url);
const SCRIPTS = {
  keeper: "scripts/testnet-keeper.mjs",
  quoter: "scripts/testnet-quoter.mjs",
};
const wanted = (process.env.HELPERS ?? "keeper").split(",").map((s) => s.trim()).filter(Boolean);
const STALE_ALERT_MIN = Number(process.env.STALE_ALERT_MIN ?? 5);
const RUN_FOR_MIN = Number(process.env.RUN_FOR_MIN ?? 0);
const RPC = process.env.HYPEREVM_TESTNET_RPC ?? "https://rpc.hyperliquid-testnet.xyz/evm";

const log = (event, extra = {}) => console.log(JSON.stringify({ ts: new Date().toISOString(), event, ...extra }));

async function alert(text) {
  log("alert", { text });
  const url = process.env.ALERT_WEBHOOK;
  if (!url) return;
  try {
    // Discord reads `content`, Slack reads `text`: send both
    await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ content: text, text }) });
  } catch (e) {
    log("alert-failed", { error: String(e).slice(0, 200) });
  }
}

// ---- supervision: restart whatever exits, waiting 5 s, then 10, 20 … up to 5 min; reset after 10 min up
const kids = new Map();
let stopping = false;
function start(name, wait = 5) {
  const file = SCRIPTS[name] ?? name;
  if (!existsSync(file.startsWith("/") ? file : new URL(file, ROOT))) throw new Error(`no helper ${name} (${file})`);
  const startedAt = Date.now();
  const child = spawn(process.execPath, [file], { cwd: ROOT, env: process.env, stdio: ["ignore", "pipe", "pipe"] });
  const tag = (s) => s.toString().split("\n").filter(Boolean).forEach((l) => console.log(`[${name}] ${l}`));
  child.stdout.on("data", tag);
  child.stderr.on("data", tag);
  kids.set(name, child);
  log("started", { helper: name, pid: child.pid });
  child.on("exit", (code, signal) => {
    if (kids.get(name) === child) kids.delete(name);
    if (stopping) return;
    const next = Date.now() - startedAt > 10 * 60_000 ? 5 : Math.min(wait * 2, 300);
    log("exited", { helper: name, code, signal, restartInS: next });
    setTimeout(() => !stopping && start(name, next), next * 1000);
  });
}
function restart(name) {
  const c = kids.get(name);
  if (c) c.kill("SIGTERM"); // its exit handler starts it again
  else start(name);
}

// ---- the watchdog: is every stock's price fresh, as the contracts see it?
const dep = JSON.parse(readFileSync(new URL("deployments/hyperevmTestnet.json", ROOT), "utf8"));
const adapter = dep.adapter;
const stocks = Object.entries(dep.markets ?? {}).map(([t, m]) => [t, m.token]);
const pub = createPublicClient({ transport: http(RPC, { retryCount: 4, retryDelay: 1500 }) });
const abi = parseAbi(["function priceOf(address token) view returns (uint256 usdWad, bool ok)"]);
let staleSince = null;
let alerted = false;
async function watch() {
  if (!adapter || !stocks.length) return;
  try {
    const res = await Promise.all(stocks.map(([, token]) => pub.readContract({ address: adapter, abi, functionName: "priceOf", args: [token] })));
    const stale = stocks.filter((_, i) => !res[i][1]).map(([t]) => t);
    if (!stale.length) {
      if (alerted) await alert("Calathus testnet: stock prices are fresh again.");
      staleSince = null;
      alerted = false;
      return;
    }
    staleSince ??= Date.now();
    const min = (Date.now() - staleSince) / 60_000;
    log("stale", { stocks: stale, minutes: Number(min.toFixed(1)) });
    if (min >= STALE_ALERT_MIN && !alerted) {
      alerted = true;
      await alert(`Calathus testnet: prices for ${stale.join(", ")} have been stale for ${Math.round(min)} min, so creating and minting baskets fails.${wanted.includes("keeper") ? " Restarting the keeper." : ""}`);
      if (wanted.includes("keeper")) restart("keeper");
    }
  } catch (e) {
    log("watch-failed", { error: String(e?.shortMessage ?? e).slice(0, 200) });
  }
}

// stagger the starts so the public RPC doesn't refuse them all at once
wanted.forEach((name, i) => setTimeout(() => start(name), i * 4000));
setInterval(watch, 60_000);
setTimeout(watch, 90_000);

function stop(why) {
  stopping = true;
  log("stopping", { why });
  for (const c of kids.values()) c.kill("SIGTERM");
  setTimeout(() => process.exit(0), 3000);
}
process.on("SIGTERM", () => stop("SIGTERM"));
process.on("SIGINT", () => stop("SIGINT"));
if (RUN_FOR_MIN > 0) setTimeout(() => stop(`ran ${RUN_FOR_MIN} min`), RUN_FOR_MIN * 60_000);
log("helpers", { helpers: wanted, staleAlertMin: STALE_ALERT_MIN, runForMin: RUN_FOR_MIN || null });
