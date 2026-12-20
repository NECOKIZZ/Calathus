// Fills basket buys that are waiting for a paused or frozen i token leg (ZapRouter.zapInOrQueue).
//
//   KEEPER_KEY=0x… node scripts/zap-queue-keeper.mjs <chain> [--once] [--rehearse]
//
// Every INTERVAL seconds (default 30) it walks the router's waiting line from queuedZapHead, and for
// each buy still waiting whose basket has every i token leg open again (legsOpen), calls
// fillQueuedZap(id). Anyone may fill; the keeper pays only gas. A fill that reverts (a leg closed
// again, or the buy's own minimum is not met) leaves the buy waiting: it is tried again next round,
// and its payer can take the dollars back with cancelQueuedZap after ZAP_CANCEL_AFTER.
import { readFileSync } from "node:fs";
import { ROOT, artifact, connect } from "./lib/deployer.mjs";

const chainKey = process.argv[2];
const REHEARSE = process.argv.includes("--rehearse");
const ONCE = process.argv.includes("--once");
const INTERVAL = Number(process.env.INTERVAL ?? 30);
if (!chainKey || chainKey.startsWith("--")) {
  console.error("usage: node scripts/zap-queue-keeper.mjs <chain> [--once] [--rehearse]");
  process.exit(1);
}
const d = JSON.parse(readFileSync(new URL(`deployments/${chainKey}${REHEARSE ? ".rehearsal" : ""}.json`, ROOT), "utf8"));
if (!d.zap) throw new Error(`no zap router in deployments/${chainKey}`);
const Zap = artifact("ZapRouter.sol", "ZapRouter");
const { pub, send, account } = await connect(chainKey, { rehearse: REHEARSE, key: process.env.KEEPER_KEY });
const Z = { address: d.zap, abi: Zap.abi };
const read = (functionName, args = []) => pub.readContract({ ...Z, functionName, args });

async function tick() {
  const head = await read("queuedZapHead");
  const count = await read("queuedZapCount");
  const open = new Map(); // basket -> legsOpen, read once per round
  let filled = 0, waiting = 0;
  for (let id = head; id < count; id++) {
    const q = await read("queuedZap", [id]);
    if (q.done) continue;
    waiting++;
    if (!open.has(q.basket)) open.set(q.basket, await read("legsOpen", [q.basket]));
    if (!open.get(q.basket)) continue;
    try {
      await pub.simulateContract({ ...Z, functionName: "fillQueuedZap", args: [id], account });
      await send(`fill waiting basket buy #${id}`, { ...Z, functionName: "fillQueuedZap", args: [id] });
      filled++;
    } catch (e) {
      console.log(`  #${id} still waiting: ${e.shortMessage ?? e.message}`);
    }
  }
  console.log(`${new Date().toISOString()}  waiting ${waiting}, filled ${filled}, line ${head}..${count}`);
}

do {
  try {
    await tick();
  } catch (e) {
    console.error(`round failed: ${e.shortMessage ?? e.message}`);
  }
  if (!ONCE) await new Promise((r) => setTimeout(r, INTERVAL * 1000));
} while (!ONCE);
