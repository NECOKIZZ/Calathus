// Keeps HIP-4 outcome vaults moving: every few seconds it asks each vault whether a batch step is due
// (pokeDue) and, if so, calls poke. Once Hyperliquid has settled an outcome it calls
// finalizeSettlement, then pokes the payout home. poke takes nothing from the caller (no price, size
// or result), so any wallet can run this, and anyone else can do the same if it stops. A stopped
// keeper only makes requests wait; a request the price keeps out is returned after 3 batches.
//
// It also runs the outcome desk (contracts/hip4/OutcomeZap.sol), where the basket deployment names
// one: every order whose outcome requests are through their batch gets `fill` (shares, the new basket
// or the dollars go to its owner, or everything back). And once an outcome has settled, it calls
// `settleOutcome` on every basket holding it, which turns a winner into USDC inside the basket.
// Both take nothing from the caller, so anyone can run them.
//
//   KEEPER_KEY=0x… node scripts/hip4-keeper.mjs [--mainnet] [--once]
import { readFileSync } from "node:fs";
import { artifact, connect, ROOT } from "./lib/deployer.mjs";

const MAINNET = process.argv.includes("--mainnet");
const ONCE = process.argv.includes("--once");
const INTERVAL = Number(process.env.INTERVAL ?? 5) * 1000;
const dep = JSON.parse(readFileSync(new URL(`deployments/hip4${MAINNET ? "" : ".testnet"}.json`, ROOT), "utf8"));
const Vault = artifact("hip4/OutcomeVault.sol", "OutcomeVault");
const Desk = artifact("hip4/OutcomeZap.sol", "OutcomeZap");
const Basket = artifact("BasketVault.sol", "BasketVault");
const Factory = artifact("BasketFactory.sol", "BasketFactory");
const baskets = JSON.parse(readFileSync(new URL(`deployments/${MAINNET ? "hyperevm" : "hyperevmTestnet"}.json`, ROOT), "utf8"));
let deskFrom = 0; // orders before this are filled or refunded
const { pub, send } = await connect(MAINNET ? "hyperevm" : "hyperevmTestnet", { key: process.env.KEEPER_KEY });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function tick() {
  for (const v of dep.vaults) {
    const c = { address: v.address, abi: Vault.abi };
    try {
      const [due, settled, settling, phase] = await Promise.all([
        pub.readContract({ ...c, functionName: "pokeDue" }),
        pub.readContract({ ...c, functionName: "settled" }),
        pub.readContract({ ...c, functionName: "settling" }),
        pub.readContract({ ...c, functionName: "phase" }),
      ]);
      if (settled) continue;
      if (due) {
        await send(`poke ${v.symbol} (phase ${phase})`, { ...c, functionName: "poke" });
      } else if (!settling && phase === 0 && Date.now() / 1000 >= v.settleTime) {
        // past the settlement time: finalize once Hyperliquid has settled (it reverts until then)
        try {
          await pub.simulateContract({ ...c, functionName: "finalizeSettlement" });
          await send(`finalize ${v.symbol}`, { ...c, functionName: "finalizeSettlement" });
        } catch {}
      }
    } catch (e) {
      console.log(`  ${v.symbol}: ${e.shortMessage ?? e.message}`);
    }
  }
}

async function desk() {
  if (!baskets.outcomeZap) return;
  const c = { address: baskets.outcomeZap, abi: Desk.abi };
  const n = Number(await pub.readContract({ ...c, functionName: "orderCount" }));
  let allDone = true;
  for (let id = deskFrom; id < n; id++) {
    const o = await pub.readContract({ ...c, functionName: "order", args: [BigInt(id)] });
    if (o.state !== 0) {
      if (allDone) deskFrom = id + 1;
      continue;
    }
    allDone = false;
    if (await pub.readContract({ ...c, functionName: "ready", args: [BigInt(id)] })) {
      await send(`fill order ${id}`, { ...c, functionName: "fill", args: [BigInt(id)] });
    }
  }
}

/** Baskets holding a settled outcome token: settle it into USDC (or drop a loser). */
async function settleBaskets() {
  if (!baskets.factory) return;
  const settled = [];
  for (const v of dep.vaults) {
    if (await pub.readContract({ address: v.address, abi: Vault.abi, functionName: "settled" })) settled.push(v);
  }
  if (!settled.length) return;
  const f = { address: baskets.factory, abi: Factory.abi };
  const count = Number(await pub.readContract({ ...f, functionName: "basketCount" }));
  for (let i = 0; i < count; i++) {
    const b = await pub.readContract({ ...f, functionName: "baskets", args: [BigInt(i)] });
    const tokens = (await pub.readContract({ address: b, abi: Basket.abi, functionName: "tokens" })).map((t) => t.toLowerCase());
    for (const v of settled) {
      if (tokens.includes(v.address.toLowerCase())) await send(`settle ${v.symbol} in ${b}`, { address: b, abi: Basket.abi, functionName: "settleOutcome", args: [v.address] });
    }
  }
}

let rounds = 0;
do {
  await tick();
  await desk().catch((e) => console.log(`  desk: ${e.shortMessage ?? e.message}`));
  if (rounds++ % 12 === 0) await settleBaskets().catch((e) => console.log(`  settle: ${e.shortMessage ?? e.message}`));
  if (!ONCE) await sleep(INTERVAL);
} while (!ONCE);
