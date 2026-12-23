// Fills Elysium's HYPE and USDC orders on the FillDesk with stocks from the keeper's wallet.
//
//   KEEPER_KEY=0x… node scripts/fill-keeper.mjs [chain=elysium] [--once] [--rehearse] [--status]
//
// --status: one look, nothing sent. Prints what the keeper holds, every open order, and how much of
// each stock it would need to fill them all (the shopping list for topping it up). See docs/KEEPERS.md.
//
// Every INTERVAL seconds (default 15) it walks the desk's orders from where it left off. For each open
// buy it delivers the basket's in-kind amounts for the shares the buyer's money is worth (less the
// desk's discount) and the desk mints them to the buyer; for each open seed it delivers the seed at the
// declared weights and the factory creates the basket for its owner. The desk checks every fill at the
// price adapter, so the keeper's sizing (scripts/lib/keeper-math.mjs) only has to stay just above that
// line. The keeper is paid the order's HYPE or USDC, less fees.
//
// Inventory: the keeper fills from the stocks in its wallet. When it's short, it logs what it needs and
// leaves the order open (the buyer can cancel any time). Buying more on Hyperliquid and bridging it to
// Elysium, and selling the HYPE it receives, is the operator's job for now.
import { readFileSync } from "node:fs";
import { erc20Abi, maxUint256 } from "viem";
import { ROOT, artifact, connect } from "./lib/deployer.mjs";
import { sharesForBuy, seedFor, usdOf } from "./lib/keeper-math.mjs";

const chainKey = process.argv[2] && !process.argv[2].startsWith("--") ? process.argv[2] : "elysium";
const REHEARSE = process.argv.includes("--rehearse");
const STATUS = process.argv.includes("--status");
const ONCE = STATUS || process.argv.includes("--once");
const INTERVAL = Number(process.env.INTERVAL ?? 15);
// DEPLOYMENT=path/to/file.json reads another deployment file (the keeper rehearsal uses its own)
const d = JSON.parse(readFileSync(process.env.DEPLOYMENT ? process.env.DEPLOYMENT : new URL(`deployments/${chainKey}${REHEARSE ? ".rehearsal" : ""}.json`, ROOT), "utf8"));
if (!d.fillDesk) throw new Error(`no fill desk in deployments/${chainKey}`);
const Factory = artifact("BasketFactory.sol", "BasketFactory");
const Vault = artifact("BasketVault.sol", "BasketVault");
const Desk = artifact("FillDesk.sol", "FillDesk");
const Adapter = artifact("interfaces/IPriceAdapter.sol", "IPriceAdapter");
const { pub, send, account } = await connect(chainKey, { rehearse: REHEARSE, key: process.env.KEEPER_KEY });
const F = { address: d.factory, abi: Factory.abi };
const D = { address: d.fillDesk, abi: Desk.abi };
const read = (c, functionName, args = []) => pub.readContract({ ...c, functionName, args });
const approved = new Set();
const decimals = new Map();
let cursor = 0n; // every order before this one is filled or cancelled

const decimalsOf = async (t) => {
  if (!decimals.has(t)) decimals.set(t, Number(await read({ address: t, abi: erc20Abi }, "decimals")));
  return decimals.get(t);
};
const balanceOf = (t) => read({ address: t, abi: erc20Abi }, "balanceOf", [account.address]);

async function approve(t) {
  if (approved.has(t)) return;
  const a = await read({ address: t, abi: erc20Abi }, "allowance", [account.address, d.fillDesk]);
  if (a < maxUint256 / 2n) await send(`approve ${t}`, { address: t, abi: erc20Abi, functionName: "approve", args: [d.fillDesk, maxUint256] });
  approved.add(t);
}

// what every open order needs, summed per stock, for --status and the topping-up log
let need = new Map();
const nameOf = new Map(Object.entries(d.markets ?? {}).map(([k, m]) => [m.token.toLowerCase(), k]));
const label = (t) => nameOf.get(t.toLowerCase()) ?? t;

/** Whether the keeper holds every amount; logs what it's short of. */
async function holds(id, tokens, amounts) {
  let ok = true;
  for (let i = 0; i < tokens.length; i++) {
    const k = tokens[i].toLowerCase();
    need.set(k, (need.get(k) ?? 0n) + amounts[i]);
    const have = await balanceOf(tokens[i]);
    if (have < amounts[i]) {
      console.log(`  order ${id}: needs ${amounts[i] - have} more raw units of ${label(tokens[i])}`);
      ok = false;
    }
  }
  return ok && !STATUS;
}

async function report() {
  console.log("\ninventory (raw units): holds / open orders need");
  const tokens = new Set([...Object.values(d.markets ?? {}).filter((m) => m.kind !== "PAY").map((m) => m.token.toLowerCase()), ...need.keys()]);
  for (const t of tokens) {
    const have = await balanceOf(t);
    const want = need.get(t) ?? 0n;
    console.log(`  ${label(t).padEnd(8)} ${String(have).padStart(26)} / ${String(want).padStart(26)}${want > have ? `  short ${want - have}` : ""}`);
  }
  const hype = await pub.getBalance({ address: account.address });
  console.log(`  gas      ${Number(hype) / 1e18} HYPE`);
  for (const [k, t] of [["WHYPE", d.whype], ["USDC", d.usdc]]) if (t) console.log(`  ${k.padEnd(8)} ${await balanceOf(t)} (paid to the keeper by fills)`);
}

async function tryFill(id, functionName, args, label) {
  try {
    await pub.simulateContract({ ...D, functionName, args, account });
  } catch (e) {
    console.log(`  order ${id}: refused (${e.shortMessage ?? e.message}), left open`);
    return false;
  }
  await send(label, { ...D, functionName, args });
  return true;
}

async function tick() {
  need = new Map();
  const adapter = { address: await read(F, "priceAdapter"), abi: Adapter.abi };
  const discountBps = Number(await read(D, "fillDiscountBps"));
  const count = await read(D, "orderCount");
  let filled = 0, open = 0, advance = true;
  for (let id = cursor; id < count; id++) {
    const o = await read(D, "order", [id]);
    if (o.status !== 1) {
      if (advance) cursor = id + 1n;
      continue;
    }
    advance = false;
    open++;
    const price = async (t) => {
      const [px, ok] = await read(adapter, "priceOf", [t]);
      if (!ok) throw new Error(`no fresh price for ${t}`);
      return px;
    };
    try {
      if (o.seed) {
        const fee = (o.pay * 100n) / 10_000n;
        const [netUsd] = await read(D, "payValue", [o.payToken, o.pay - fee]);
        const p = await read(D, "seedParams", [id]);
        const legs = [];
        for (let k = 0; k < p.tokens.length; k++) {
          legs.push({ decimals: await decimalsOf(p.tokens[k]), px: await price(p.tokens[k]), weightBps: Number(p.weightsBps[k]) });
        }
        const amounts = seedFor({ netUsd, discountBps, legs });
        if (!(await holds(id, p.tokens, amounts))) continue;
        for (const t of p.tokens) await approve(t);
        if (await tryFill(id, "fillSeed", [id, amounts], `fill seed ${id} (${p.symbol})`)) filled++;
      } else {
        const V = { address: o.basket, abi: Vault.abi };
        const creatorFeeBps = BigInt(await read(V, "creatorFeeBps"));
        const net = o.pay - (o.pay * 25n) / 10_000n - (o.pay * creatorFeeBps) / 10_000n;
        const [netUsd] = await read(D, "payValue", [o.payToken, net]);
        const tokens = await read(V, "tokens");
        // a basket's settled cash (USDC from a settled outcome) counts at $1, as the desk counts it
        const cash = (await read(V, "cash")).toLowerCase();
        let navUsd = 0n;
        for (const t of tokens) navUsd += usdOf(await read(V, "held", [t]), t.toLowerCase() === cash ? 10n ** 18n : await price(t), await decimalsOf(t));
        const supply = await read(V, "totalSupply");
        const shares = sharesForBuy({ netUsd, navUsd, supply, discountBps });
        if (shares < o.minShares) {
          console.log(`  order ${id}: worth ${shares} shares at today's prices, under the buyer's minimum ${o.minShares}`);
          continue;
        }
        const amounts = await read(V, "previewMint", [shares]);
        if (!(await holds(id, tokens, amounts))) continue;
        for (const t of tokens) await approve(t);
        if (await tryFill(id, "fillBuy", [id, shares], `fill buy ${id}: ${shares} shares of ${o.basket}`)) filled++;
      }
    } catch (e) {
      console.log(`  order ${id}: ${e.shortMessage ?? e.message}, left open`);
    }
  }
  console.log(`${new Date().toISOString()} ${open} open orders, ${filled} filled`);
  if (STATUS) await report();
}

if (ONCE) await tick();
else {
  for (;;) {
    await tick().catch((e) => console.error("tick failed:", e.shortMessage ?? e.message));
    await new Promise((r) => setTimeout(r, INTERVAL * 1000));
  }
}
