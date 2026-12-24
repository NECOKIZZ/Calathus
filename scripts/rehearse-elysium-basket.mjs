// End-to-end rehearsal on a local fork of Elysium mainnet, after `deploy-elysium.mjs --rehearse` and
// `elysium-keeper.mjs --rehearse --once`: gives the test account real bridged stock tokens (by
// impersonating the bridge gateway, the only minter), prices them through the deployed adapter,
// creates a four-stock basket with a $100 seed, mints and redeems.
import { readFileSync } from "node:fs";
import { createPublicClient, createWalletClient, http, defineChain, parseAbi, getAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";

const ROOT = new URL("../", import.meta.url);
const d = JSON.parse(readFileSync(new URL("deployments/elysium.rehearsal.json", ROOT), "utf8"));
const art = (p, n) => JSON.parse(readFileSync(new URL(`artifacts/contracts/${p}/${n}.json`, ROOT), "utf8"));
const Adapter = art("HyperCorePriceAdapter.sol", "HyperCorePriceAdapter");
const Factory = art("BasketFactory.sol", "BasketFactory");
const Vault = art("BasketVault.sol", "BasketVault");
const rpcUrl = "http://127.0.0.1:8545";
const chain = defineChain({ id: d.chainId, name: "fork", nativeCurrency: { name: "HYPE", symbol: "HYPE", decimals: 18 }, rpcUrls: { default: { http: [rpcUrl] } } });
const transport = http(rpcUrl);
const pub = createPublicClient({ chain, transport });
const me = privateKeyToAccount("0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80");
const wallet = createWalletClient({ account: me, chain, transport });
const raw = (method, params) => fetch(rpcUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }).then((r) => r.json());
const erc20 = parseAbi([
  "function l2Gateway() view returns (address)",
  "function bridgeMint(address,uint256)",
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

const pick = { NVDAX: 3000, SPYX: 3000, QQQX: 2000, EQTSLA: 2000 }; // NVDA 30, SPY 30, QQQ 20, TSLA 20
const legs = [];
for (const [name, w] of Object.entries(pick)) {
  const token = getAddress(d.markets[name].token);
  const [px, ok] = await pub.readContract({ address: d.adapter, abi: Adapter.abi, functionName: "priceOf", args: [token] });
  const dec = await pub.readContract({ address: token, abi: erc20, functionName: "decimals" });
  const sym = await pub.readContract({ address: token, abi: erc20, functionName: "symbol" });
  console.log(`${name.padEnd(7)} ${sym.padEnd(8)} $${(Number(px) / 1e18).toFixed(2)} usable=${ok} decimals=${dec}`);
  if (!ok) throw new Error(`${name} has no usable price`);
  // the bridge gateway is the token's only minter: impersonate it to give ourselves 1,000 tokens
  const gw = await pub.readContract({ address: token, abi: erc20, functionName: "l2Gateway" });
  await raw("hardhat_impersonateAccount", [gw]);
  await raw("hardhat_setBalance", [gw, "0x56BC75E2D63100000"]);
  const h = (await raw("eth_sendTransaction", [{ from: gw, to: token, data: encodeMint(me.address, 1000n * 10n ** BigInt(dec)) }])).result;
  await wait(h);
  await wait(await wallet.writeContract({ address: token, abi: erc20, functionName: "approve", args: [d.factory, 2n ** 256n - 1n] }));
  // $100 seed at the adapter's prices, rounded up a hair so the total clears $100
  const seed = (100n * 10n ** 18n * BigInt(w) / 10_000n) * 10n ** BigInt(dec) / px + 1n;
  legs.push({ name, token, w, dec, seed });
}
function encodeMint(to, amt) {
  return "0x8c2a993e" + to.slice(2).toLowerCase().padStart(64, "0") + amt.toString(16).padStart(64, "0"); // bridgeMint(address,uint256)
}

// The seed target needs HYPE's price. A rehearsal deployed without WHYPE has no HYPE market, so the
// owner (the test key here) posts Hyperliquid's mid, as the owner's fallback does on a real chain.
{
  const [, hypeOk] = await pub.readContract({ address: d.factory, abi: Factory.abi, functionName: "hypePrice" });
  if (!hypeOk) {
    const mids = await (await fetch("https://api.hyperliquid.xyz/info", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "allMids" }) })).json();
    const px = Number(mids.HYPE);
    if (!(px > 0)) throw new Error("no HYPE mid from Hyperliquid");
    await wait(await wallet.writeContract({ address: d.factory, abi: Factory.abi, functionName: "setHypePriceUsd18", args: [BigInt(Math.round(px * 1e6)) * 10n ** 12n] }));
    console.log(`HYPE priced by the owner's post: $${px.toFixed(2)} (no WHYPE market in this rehearsal)`);
  }
}

legs.sort((a, b) => (BigInt(a.token) < BigInt(b.token) ? -1 : 1));
const p = {
  name: "Core Four",
  symbol: "CORE4",
  tokens: legs.map((l) => l.token),
  weightsBps: legs.map((l) => l.w),
  seedAmounts: legs.map((l) => l.seed),
  thesis: "Rehearsal basket: the most liquid stock tokens on the chain, to prove create, mint and redeem.",
};
// fill any remaining NewBasket fields with defaults from the ABI
const createAbi = Factory.abi.find((x) => x.name === "createBasket");
const struct = Object.fromEntries(createAbi.inputs[0].components.map((c) => [c.name, p[c.name] ?? (c.type.startsWith("uint") ? 0 : c.type === "bool" ? false : c.type === "address" ? "0x0000000000000000000000000000000000000000" : c.type.endsWith("[]") ? [] : "")]));
const sim = await pub.simulateContract({ address: d.factory, abi: Factory.abi, functionName: "createBasket", args: [struct], account: me });
await wait(await wallet.writeContract(sim.request));
const basket = sim.result;
const supply = await pub.readContract({ address: basket, abi: Vault.abi, functionName: "totalSupply" });
console.log(`\nbasket ${basket} created: ${(Number(supply) / 1e18).toFixed(4)} shares for a $100 seed`);

for (const l of legs) await wait(await wallet.writeContract({ address: l.token, abi: erc20, functionName: "approve", args: [basket, 2n ** 256n - 1n] }));
const maxes = legs.map(() => 2n ** 256n - 1n);
await wait(await wallet.writeContract({ address: basket, abi: Vault.abi, functionName: "mint", args: [5n * 10n ** 18n, me.address, maxes] }));
await wait(await wallet.writeContract({ address: basket, abi: Vault.abi, functionName: "redeem", args: [5n * 10n ** 18n, me.address, legs.map(() => 0n)] }));
for (const l of legs) {
  const held = await pub.readContract({ address: basket, abi: Vault.abi, functionName: "held", args: [l.token] });
  console.log(`  ${l.name.padEnd(7)} vault holds ${(Number(held) / 10 ** l.dec).toFixed(6)}`);
}
const after = await pub.readContract({ address: basket, abi: Vault.abi, functionName: "totalSupply" });
console.log(`minted and redeemed 5 shares; supply back to ${(Number(after) / 1e18).toFixed(4)}\nPASS`);
