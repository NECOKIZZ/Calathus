// Keeps Balanced baskets at their weights through BasketRebalancer.
//
//   KEEPER_KEY=0x… node scripts/rebalance-keeper.mjs <chain> [--once] [--rehearse]
//
// Every INTERVAL seconds (default 300) it reads every Balanced basket on the chain, prices each holding
// with the factory's price adapter, and where a holding is more than 2 weight points from target, plans
// one trade (scripts/lib/keeper-math.mjs): sell the most overweight holding, buy the most underweight.
// The keeper pays in the stock it buys from its own wallet and gets the stock it sells, at the adapter's
// price less the rebalancer's discount. BasketRebalancer.check is simulated first, so a trade the
// contract would refuse is never sent.
//
// Inventory: the keeper needs the stocks it buys in its wallet. When it's short, it logs what it needs
// and skips that basket; topping it up (a DEX on Robinhood Chain; Hyperliquid and the bridge on
// Elysium) is the operator's job for now.
//
// Turning Balanced baskets on, once this keeper runs:
//   rebalancer.setKeeper(<keeper>, true); factory.setRebalancer(<rebalancer>)
import { readFileSync } from "node:fs";
import { erc20Abi, maxUint256 } from "viem";
import { ROOT, artifact, connect } from "./lib/deployer.mjs";
import { planRebalance } from "./lib/keeper-math.mjs";

const chainKey = process.argv[2];
const REHEARSE = process.argv.includes("--rehearse");
const ONCE = process.argv.includes("--once");
const INTERVAL = Number(process.env.INTERVAL ?? 300);
if (!chainKey || chainKey.startsWith("--")) {
  console.error("usage: node scripts/rebalance-keeper.mjs <chain> [--once] [--rehearse]");
  process.exit(1);
}
const d = JSON.parse(readFileSync(new URL(`deployments/${chainKey}${REHEARSE ? ".rehearsal" : ""}.json`, ROOT), "utf8"));
if (!d.rebalancer) throw new Error(`no rebalancer in deployments/${chainKey}`);
const Factory = artifact("BasketFactory.sol", "BasketFactory");
const Vault = artifact("BasketVault.sol", "BasketVault");
const Rebalancer = artifact("BasketRebalancer.sol", "BasketRebalancer");
const Adapter = artifact("interfaces/IPriceAdapter.sol", "IPriceAdapter");
const { pub, send, account } = await connect(chainKey, { rehearse: REHEARSE, key: process.env.KEEPER_KEY });
const F = { address: d.factory, abi: Factory.abi };
const R = { address: d.rebalancer, abi: Rebalancer.abi };
const read = (c, functionName, args = []) => pub.readContract({ ...c, functionName, args });
const approved = new Set();
const decimals = new Map();

async function decimalsOf(t) {
  if (!decimals.has(t)) decimals.set(t, Number(await read({ address: t, abi: erc20Abi }, "decimals")));
  return decimals.get(t);
}

async function tick() {
  const live = await read(F, "rebalancer");
  if (/^0x0+$/.test(live)) return console.log("Balanced baskets are switched off at the factory (no rebalancer set)");
  const adapter = { address: await read(F, "priceAdapter"), abi: Adapter.abi };
  const discountBps = Number(await read(R, "discountBps"));
  const n = await read(F, "basketCount");
  let traded = 0, balanced = 0;
  for (let i = 0n; i < n; i++) {
    const basket = await read(F, "baskets", [i]);
    const V = { address: basket, abi: Vault.abi };
    if (Number(await read(V, "mode")) !== 1) continue; // Wild
    balanced++;
    const tokens = await read(V, "tokens");
    const weights = await read(V, "weights");
    const holdings = [];
    let priced = true;
    for (let k = 0; k < tokens.length; k++) {
      const [px, ok] = await read(adapter, "priceOf", [tokens[k]]);
      if (!ok) priced = false;
      holdings.push({ decimals: await decimalsOf(tokens[k]), px, held: await read(V, "held", [tokens[k]]), weightBps: Number(weights[k]) });
    }
    if (!priced) {
      console.log(`  ${basket}: a holding has no fresh price, skipped`);
      continue;
    }
    const p = planRebalance(holdings, { discountBps });
    if (!p) continue;
    const buyToken = tokens[p.buy];
    const have = await read({ address: buyToken, abi: erc20Abi }, "balanceOf", [account.address]);
    if (have < p.buyAmount) {
      console.log(`  ${basket}: needs ${p.buyAmount - have} more of ${buyToken} to trade, skipped`);
      continue;
    }
    if (!approved.has(buyToken)) {
      const allowance = await read({ address: buyToken, abi: erc20Abi }, "allowance", [account.address, d.rebalancer]);
      if (allowance < p.buyAmount) await send(`approve ${buyToken}`, { address: buyToken, abi: erc20Abi, functionName: "approve", args: [d.rebalancer, maxUint256] });
      approved.add(buyToken);
    }
    const args = [basket, BigInt(p.sell), BigInt(p.buy), p.sellAmount, p.buyAmount];
    try {
      await pub.simulateContract({ ...R, functionName: "rebalance", args, account });
    } catch (e) {
      console.log(`  ${basket}: refused (${e.shortMessage ?? e.message}), skipped`);
      continue;
    }
    await send(`rebalance ${basket}: sell ${p.sellAmount} of ${tokens[p.sell]}, buy ${p.buyAmount} of ${buyToken}`, { ...R, functionName: "rebalance", args });
    traded++;
  }
  console.log(`${new Date().toISOString()} ${balanced} Balanced baskets, ${traded} trades`);
}

if (ONCE) await tick();
else {
  for (;;) {
    await tick().catch((e) => console.error("tick failed:", e.shortMessage ?? e.message));
    await new Promise((r) => setTimeout(r, INTERVAL * 1000));
  }
}
