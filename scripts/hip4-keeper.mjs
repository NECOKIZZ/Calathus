// Keeps HIP-4 outcome vaults moving: every few seconds it asks each vault whether a batch step is due
// (pokeDue) and, if so, calls poke. Once Hyperliquid has settled an outcome it calls
// finalizeSettlement, then pokes the payout home. poke takes nothing from the caller (no price, size
// or result), so any wallet can run this, and anyone else can do the same if it stops. A stopped
// keeper only makes requests wait; a request the price keeps out is returned after 3 batches.
//
//   KEEPER_KEY=0x… node scripts/hip4-keeper.mjs [--mainnet] [--once]
import { readFileSync } from "node:fs";
import { artifact, connect, ROOT } from "./lib/deployer.mjs";

const MAINNET = process.argv.includes("--mainnet");
const ONCE = process.argv.includes("--once");
const INTERVAL = Number(process.env.INTERVAL ?? 5) * 1000;
const dep = JSON.parse(readFileSync(new URL(`deployments/hip4${MAINNET ? "" : ".testnet"}.json`, ROOT), "utf8"));
const Vault = artifact("hip4/OutcomeVault.sol", "OutcomeVault");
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

do {
  await tick();
  if (!ONCE) await sleep(INTERVAL);
} while (!ONCE);
