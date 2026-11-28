// Zap rehearsal on a local fork of Robinhood Chain, after `npm run robinhood:rehearse` (which deploys
// the contracts and the ZapRouter and leaves a basket): gives the test account USDG, zaps $10 and
// $1,000 into the basket through the real USDG pools, then zaps all of it back out. Reports what each
// dollar bought against the basket's value at the adapter's prices: fees, pool fees and price impact.
//
//   node scripts/rehearse-zap.mjs [usd …]       (default: 10 1000)
import { readFileSync } from "node:fs";
import { getAddress, parseAbi, keccak256, encodeAbiParameters, pad, toHex } from "viem";
import { ROOT, artifact, connect } from "./lib/deployer.mjs";

const amounts = process.argv.slice(2).map(Number).filter((x) => x > 0);
const sizes = amounts.length ? amounts : [10, 1000, 10000];
const d = JSON.parse(readFileSync(new URL("deployments/robinhood.rehearsal.json", ROOT), "utf8"));
if (!d.zap) throw new Error("no zap in the rehearsal deployment: run npm run robinhood:rehearse first");
const Zap = artifact("ZapRouter.sol", "ZapRouter");
const Factory = artifact("BasketFactory.sol", "BasketFactory");
const Vault = artifact("BasketVault.sol", "BasketVault");
const Adapter = artifact("ChainlinkPriceAdapter.sol", "ChainlinkPriceAdapter");
const { pub, wallet, account: me, raw } = await connect("robinhood", { rehearse: true });
const erc20 = parseAbi(["function balanceOf(address) view returns (uint256)", "function approve(address,uint256) returns (bool)", "function decimals() view returns (uint8)"]);
const USDG = getAddress(d.dollar.token);
const wait = async (h) => {
  const rc = await pub.waitForTransactionReceipt({ hash: h });
  if (rc.status !== "success") throw new Error("reverted " + h);
  return rc;
};

/** Give `who` an amount of a token by writing its balance slot (the usual layouts). */
async function deal(token, who, amount) {
  const NS = 0x52c63247e1f47db19d5ce0460030c497f067ca4cebf71ba98eeadabe20bace00n;
  for (const slot of [...Array(20).keys()].map(BigInt).concat([51n, 101n, NS])) {
    const key = keccak256(encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [who, slot]));
    const before = (await raw("eth_getStorageAt", [token, key, "latest"])).result;
    await raw("hardhat_setStorageAt", [token, key, pad(toHex(amount))]);
    if ((await pub.readContract({ address: token, abi: erc20, functionName: "balanceOf", args: [who] })) === amount) return;
    await raw("hardhat_setStorageAt", [token, key, before]);
  }
  throw new Error(`no balance slot found for ${token}`);
}

const basket = await pub.readContract({ address: d.factory, abi: Factory.abi, functionName: "baskets", args: [0n] });
const tokens = await pub.readContract({ address: basket, abi: Vault.abi, functionName: "tokens" });
const sym = Object.fromEntries(Object.entries(d.markets).map(([k, m]) => [m.token.toLowerCase(), k]));
console.log(`basket ${basket}: ${tokens.map((t) => sym[t.toLowerCase()]).join(", ")}`);

/** NAV per share at the adapter's prices, and the split (each token's dollar value per share). */
async function navAndSplit() {
  const [held, supply] = await Promise.all([
    pub.readContract({ address: basket, abi: Vault.abi, functionName: "holdings" }),
    pub.readContract({ address: basket, abi: Vault.abi, functionName: "totalSupply" }),
  ]);
  const split = [];
  let nav = 0;
  for (let i = 0; i < tokens.length; i++) {
    const [px] = await pub.readContract({ address: d.adapter, abi: Adapter.abi, functionName: "priceOf", args: [tokens[i]] });
    const dec = await pub.readContract({ address: tokens[i], abi: erc20, functionName: "decimals" });
    const v = (held[i] * px) / 10n ** BigInt(dec); // USD wad held of this token
    split.push(v);
    nav += Number(v) / 1e18;
  }
  return { nav: nav / (Number(supply) / 1e18), split };
}

// a local fork can't run Arbitrum's precompiles; Aerodrome's pools call ArbSys.arbBlockNumber()
await raw("hardhat_setCode", ["0x0000000000000000000000000000000000000064", artifact("mocks/MockArbSys.sol", "MockArbSys").deployedBytecode]);
await deal(USDG, me.address, 1_000_000n * 10n ** 6n);
await wait(await wallet.writeContract({ address: USDG, abi: erc20, functionName: "approve", args: [d.zap, 2n ** 256n - 1n] }));
await wait(await wallet.writeContract({ address: basket, abi: erc20, functionName: "approve", args: [d.zap, 2n ** 256n - 1n] }));

let ok = true;
for (const usd of sizes) {
  const { nav, split } = await navAndSplit();
  const usdIn = BigInt(Math.round(usd * 1e6));
  // all through each stock's first route, then the same size split 50/50 where a stock has two
  const one = tokens.map(() => 10_000);
  const half = tokens.map(() => 5_000);
  const simOne = await pub.simulateContract({ account: me, address: d.zap, abi: Zap.abi, functionName: "zapIn", args: [basket, usdIn, split, one, 1n, me.address] });
  const simHalf = await pub.simulateContract({ account: me, address: d.zap, abi: Zap.abi, functionName: "zapIn", args: [basket, usdIn, split, half, 1n, me.address] });
  const better = simHalf.result > simOne.result;
  const sim = better ? simHalf : simOne;
  console.log(`\n$${usd}: one route ${(Number(simOne.result) / 1e18).toFixed(6)} shares, split 50/50 ${(Number(simHalf.result) / 1e18).toFixed(6)} shares: using ${better ? "the split" : "one route"}`);
  await wait(await wallet.writeContract(sim.request));
  const shares = Number(sim.result) / 1e18;
  const worth = shares * nav;
  const costIn = (1 - worth / usd) * 100;
  console.log(`zap in  $${usd}: ${shares.toFixed(6)} shares worth $${worth.toFixed(2)} at NAV $${nav.toFixed(4)}  (all-in cost ${costIn.toFixed(2)}%: 0.20% protocol + pool fees + price impact)`);
  const simOut = await pub.simulateContract({ account: me, address: d.zap, abi: Zap.abi, functionName: "zapOut", args: [basket, sim.result, better ? half : one, 0n, me.address] });
  await wait(await wallet.writeContract(simOut.request));
  const out = Number(simOut.result) / 1e6;
  const costOut = (1 - out / worth) * 100;
  console.log(`zap out ${shares.toFixed(6)} shares: $${out.toFixed(2)}  (all-in cost ${costOut.toFixed(2)}%)   round trip: $${usd} -> $${out.toFixed(2)}`);
  if (!(shares > 0 && out > 0 && out < usd)) ok = false;
}
// create a basket with USDG: $25 at 40/30/30 of three of the first basket's stocks
{
  const toks = [...tokens].slice(0, 3).sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1));
  const p = { name: "Made With Dollars", symbol: "MWD", tokens: toks, weightsBps: [4000, 3000, 3000], seedAmounts: [0n, 0n, 0n], creatorFeeBps: 0, mode: 0, thesis: "Rehearsal basket: the most liquid stock tokens on the chain, to prove create, mint and redeem." };
  const sim = await pub.simulateContract({ account: me, address: d.zap, abi: Zap.abi, functionName: "zapCreate", args: [p, 25_000_000n, [10_000, 10_000, 10_000], 1n] });
  await wait(await wallet.writeContract(sim.request));
  const sh = await pub.readContract({ address: sim.result, abi: erc20, functionName: "balanceOf", args: [me.address] });
  console.log(`\nzap create: $25 of USDG made basket ${sim.result} (${toks.map((t) => sym[t.toLowerCase()]).join(", ")}); creator holds ${(Number(sh) / 1e18).toFixed(4)} shares`);
  if (sh === 0n) ok = false;
}
const left = await pub.readContract({ address: USDG, abi: erc20, functionName: "balanceOf", args: [d.zap] });
console.log(`\nrouter holds ${left} USDG after (must be 0)`);
console.log(ok && left === 0n ? "PASS" : "FAIL");
process.exit(ok && left === 0n ? 0 : 1);
