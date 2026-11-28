// End-to-end basket rehearsal on a local fork, after a --rehearse deploy:
//   node scripts/rehearse-basket.mjs robinhood|elysium [TICKER=weight …]
// Gives the test account real stock tokens (by writing its balance into the token's storage, the
// same trick as Foundry's deal), prices them through the deployed adapter, creates a basket with a
// $100 seed, then mints and redeems. Base's B20 tokens are chain precompiles a local fork cannot run,
// so Base's basket path is checked live with `npm run probe:base` instead.
import { readFileSync } from "node:fs";
import { getAddress, parseAbi, keccak256, encodeAbiParameters, pad, toHex } from "viem";
import { ROOT, artifact, connect } from "./lib/deployer.mjs";

const chainKey = process.argv[2];
const DEFAULT = {
  robinhood: { SPY: 3000, NVDA: 3000, QQQ: 2000, TSLA: 2000 },
  elysium: { NVDAX: 3000, SPYX: 3000, QQQX: 2000, EQTSLA: 2000 },
};
const args = process.argv.slice(3).filter((a) => a.includes("="));
const pick = args.length ? Object.fromEntries(args.map((a) => a.split("=")).map(([k, v]) => [k, Number(v) * 100])) : DEFAULT[chainKey];
if (!pick) {
  console.error("usage: node scripts/rehearse-basket.mjs robinhood|elysium [TICKER=percent …]");
  process.exit(1);
}
const d = JSON.parse(readFileSync(new URL(`deployments/${chainKey}.rehearsal.json`, ROOT), "utf8"));
const Adapter = artifact(chainKey === "elysium" ? "HyperCorePriceAdapter.sol" : "ChainlinkPriceAdapter.sol", chainKey === "elysium" ? "HyperCorePriceAdapter" : "ChainlinkPriceAdapter");
const Factory = artifact("BasketFactory.sol", "BasketFactory");
const Vault = artifact("BasketVault.sol", "BasketVault");
const { pub, wallet, account: me, raw } = await connect(chainKey, { rehearse: true });
const erc20 = parseAbi([
  "function decimals() view returns (uint8)",
  "function symbol() view returns (string)",
  "function balanceOf(address) view returns (uint256)",
  "function approve(address,uint256) returns (bool)",
]);
const wait = async (hash) => {
  const rc = await pub.waitForTransactionReceipt({ hash });
  if (rc.status !== "success") throw new Error("reverted " + hash);
  return rc;
};
const MAX = 2n ** 256n - 1n;

/** Write `amount` as `who`'s balance: find the balances mapping by trying the usual slots. */
async function deal(token, who, amount) {
  // OpenZeppelin v5 upgradeable ERC20 keeps its storage at an ERC-7201 namespace
  const NS = 0x52c63247e1f47db19d5ce0460030c497f067ca4cebf71ba98eeadabe20bace00n;
  // plain slots, OpenZeppelin v4 upgradeable (balances at 51), and the v5 namespace
  const candidates = [...Array(12).keys()].map(BigInt).concat([51n, NS]);
  for (const slot of candidates) {
    const key = keccak256(encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [who, slot]));
    const before = (await raw("eth_getStorageAt", [token, key, "latest"])).result;
    await raw("hardhat_setStorageAt", [token, key, pad(toHex(amount))]);
    const bal = await pub.readContract({ address: token, abi: erc20, functionName: "balanceOf", args: [who] });
    if (bal === amount) return;
    await raw("hardhat_setStorageAt", [token, key, before]);
  }
  throw new Error(`could not find the balance slot of ${token}`);
}

const legs = [];
for (const [name, w] of Object.entries(pick)) {
  const mk = d.markets[name];
  if (!mk) throw new Error(`${name} is not a market on ${chainKey}`);
  const token = getAddress(mk.token);
  const [px, ok] = await pub.readContract({ address: d.adapter, abi: Adapter.abi, functionName: "priceOf", args: [token] });
  const dec = await pub.readContract({ address: token, abi: erc20, functionName: "decimals" });
  console.log(`${name.padEnd(7)} $${(Number(px) / 1e18).toFixed(2)} usable=${ok} decimals=${dec}`);
  if (!ok) throw new Error(`${name} has no usable price (stale feed or paused: try again on a weekday)`);
  await deal(token, me.address, 1000n * 10n ** BigInt(dec));
  await wait(await wallet.writeContract({ address: token, abi: erc20, functionName: "approve", args: [d.factory, MAX] }));
  const seed = ((100n * 10n ** 18n * BigInt(w)) / 10_000n) * 10n ** BigInt(dec) / px + 1n; // $100 at the adapter's prices
  legs.push({ name, token, w, dec, seed });
}
legs.sort((a, b) => (BigInt(a.token) < BigInt(b.token) ? -1 : 1));
const p = { name: "Rehearsal", symbol: "RHSL", tokens: legs.map((l) => l.token), weightsBps: legs.map((l) => l.w), seedAmounts: legs.map((l) => l.seed), creatorFeeBps: 0, mode: 0, thesis: "Rehearsal basket: the most liquid stock tokens on the chain, to prove create, mint and redeem." };
const sim = await pub.simulateContract({ address: d.factory, abi: Factory.abi, functionName: "createBasket", args: [p], account: me });
await wait(await wallet.writeContract(sim.request));
const basket = sim.result;
const supply = await pub.readContract({ address: basket, abi: Vault.abi, functionName: "totalSupply" });
console.log(`\nbasket ${basket} created: ${(Number(supply) / 1e18).toFixed(4)} shares for a $100 seed`);
for (const l of legs) await wait(await wallet.writeContract({ address: l.token, abi: erc20, functionName: "approve", args: [basket, MAX] }));
await wait(await wallet.writeContract({ address: basket, abi: Vault.abi, functionName: "mint", args: [5n * 10n ** 18n, me.address, legs.map(() => MAX)] }));
await wait(await wallet.writeContract({ address: basket, abi: Vault.abi, functionName: "redeem", args: [5n * 10n ** 18n, me.address, legs.map(() => 0n)] }));
const after = await pub.readContract({ address: basket, abi: Vault.abi, functionName: "totalSupply" });
console.log(`minted and redeemed 5 shares; supply back to ${(Number(after) / 1e18).toFixed(4)}\nPASS`);
