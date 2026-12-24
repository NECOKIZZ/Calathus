// League rehearsal on a local fork of Robinhood Chain, after a robinhood --rehearse deploy made with
// LEAGUE_GENESIS a day in the past (round 1 in progress) and the basket + zap rehearsals (which leave
// two baskets and USDG in the test wallet):
//   1. makes two more baskets with USDG, tops every basket up to ~$600 and stakes all of it
//      (stakes count from round 2);
//   2. jumps three weeks and 31 minutes ahead and runs the keeper: round 1 voids (nothing counted),
//      round 2 voids (the new baskets aren't a full round old), round 3's prizes are submitted with made-up returns
//      (a fork's prices never move), and a day later a second keeper run pays them;
//   3. claims the prizes and unstakes everything.
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { parseAbi, getAddress } from "viem";
import { ROOT, artifact, connect } from "./lib/deployer.mjs";

const d = JSON.parse(readFileSync(new URL("deployments/robinhood.rehearsal.json", ROOT), "utf8"));
const Zap = artifact("ZapRouter.sol", "ZapRouter");
const Factory = artifact("BasketFactory.sol", "BasketFactory");
const League = artifact("FundingLeague.sol", "FundingLeague");
const Vault = artifact("BasketVault.sol", "BasketVault");
const Adapter = artifact("ChainlinkPriceAdapter.sol", "ChainlinkPriceAdapter");
const { pub, wallet, account: me, raw } = await connect("robinhood", { rehearse: true });
const erc20 = parseAbi(["function approve(address,uint256) returns (bool)", "function balanceOf(address) view returns (uint256)"]);
const wait = async (h) => {
  const rc = await pub.waitForTransactionReceipt({ hash: h });
  if (rc.status !== "success") throw new Error("reverted " + h);
};
const tx = async (req) => wait(await wallet.writeContract({ ...req, account: me }));
const MAX = 2n ** 256n - 1n;
const tok = (s) => getAddress(d.markets[s].token);

// 1. two more baskets, made with $700 of USDG each
for (const [name, sym, set] of [
  ["Big Platforms", "BIGP", ["MSFT", "AMZN", "GOOGL"]],
  ["Crypto Rails", "RAIL", ["COIN", "MSTR", "CRCL"]],
]) {
  const toks = set.map(tok).sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1));
  const p = { name, symbol: sym, tokens: toks, weightsBps: [3400, 3300, 3300], seedAmounts: [0n, 0n, 0n], creatorFeeBps: 0, mode: 0, thesis: "A rehearsal basket for the Funding League: four baskets, so a round can be scored." };
  const sim = await pub.simulateContract({ account: me, address: d.zap, abi: Zap.abi, functionName: "zapCreate", args: [p, 700_000_000n, [10_000, 10_000, 10_000], 1n] });
  await wait(await wallet.writeContract(sim.request));
}
const n = Number(await pub.readContract({ address: d.factory, abi: Factory.abi, functionName: "basketCount" }));
const baskets = await Promise.all(Array.from({ length: n }, (_, i) => pub.readContract({ address: d.factory, abi: Factory.abi, functionName: "baskets", args: [BigInt(i)] })));
console.log(`${n} baskets in the factory`);

const ids = [];
for (const b of baskets) {
  const [tokens, held] = await Promise.all([
    pub.readContract({ address: b, abi: Vault.abi, functionName: "tokens" }),
    pub.readContract({ address: b, abi: Vault.abi, functionName: "holdings" }),
  ]);
  const bal = await pub.readContract({ address: b, abi: erc20, functionName: "balanceOf", args: [me.address] });
  if (bal < 55n * 10n ** 18n) {
    // the split: each stock's dollar value in the basket (all Robinhood stock tokens have 18 decimals)
    const split = [];
    for (let i = 0; i < tokens.length; i++) {
      const [px] = await pub.readContract({ address: d.adapter, abi: Adapter.abi, functionName: "priceOf", args: [tokens[i]] });
      split.push((held[i] * px) / 10n ** 18n);
    }
    await tx({ address: d.zap, abi: Zap.abi, functionName: "zapIn", args: [b, 600_000_000n, split, tokens.map(() => 10_000), 1n, me.address] });
  }
  const shares = await pub.readContract({ address: b, abi: erc20, functionName: "balanceOf", args: [me.address] });
  await tx({ address: b, abi: erc20, functionName: "approve", args: [d.league, MAX] });
  const sim = await pub.simulateContract({ account: me, address: d.league, abi: League.abi, functionName: "stake", args: [b, shares] });
  await wait(await wallet.writeContract(sim.request));
  ids.push(sim.result);
  console.log(`staked ${(Number(shares) / 1e18).toFixed(3)} shares of ${b}`);
}

// 2. three weeks on, plus the 30 minutes after the open, then the keeper
const end3 = Number(await pub.readContract({ address: d.league, abi: League.abi, functionName: "roundEnd", args: [3] }));
const now = Number((await pub.getBlock()).timestamp);
await raw("evm_increaseTime", [end3 + 31 * 60 - now]);
await raw("evm_mine", []);
execFileSync("node", ["scripts/league-keeper.mjs", "robinhood", "--rehearse"], { stdio: "inherit", env: { ...process.env, TEST_RETURNS: "4,2.5,1,-1.5" } });
// the prizes wait out the one-day challenge window, then the next keeper run pays them
await raw("evm_increaseTime", [24 * 3600 + 60]);
await raw("evm_mine", []);
execFileSync("node", ["scripts/league-keeper.mjs", "robinhood", "--rehearse"], { stdio: "inherit" });

// 3. claim and leave
const USDG = getAddress(d.dollar.token);
const before = await pub.readContract({ address: USDG, abi: erc20, functionName: "balanceOf", args: [me.address] });
for (const id of ids) {
  const [usdOwed] = await pub.readContract({ address: d.league, abi: League.abi, functionName: "claimable", args: [id] });
  if (usdOwed > 0n) await tx({ address: d.league, abi: League.abi, functionName: "claim", args: [id] });
}
const after = await pub.readContract({ address: USDG, abi: erc20, functionName: "balanceOf", args: [me.address] });
const st3 = Number(await pub.readContract({ address: d.league, abi: League.abi, functionName: "status", args: [3] }));
console.log(`round 3: ${["OPEN", "SETTLED", "VOID", "PROPOSED"][st3]}; prizes claimed $${(Number(after - before) / 1e6).toFixed(4)}`);
for (const id of ids) await tx({ address: d.league, abi: League.abi, functionName: "unstake", args: [id] });
// what stays in the League is exactly round 4's pot (the leavers' funding for the day and 31 minutes of it)
// plus rounding dust
const left = await Promise.all(baskets.map((b) => pub.readContract({ address: b, abi: erc20, functionName: "balanceOf", args: [d.league] })));
const pot4 = await Promise.all(baskets.map((b) => pub.readContract({ address: d.league, abi: League.abi, functionName: "potShares", args: [b, 4] })));
console.log(`shares left in the League: ${left.map((x, i) => `${x} (round 4 pot ${pot4[i]})`).join(", ")}`);
const ok = st3 === 1 && after > before && left.every((x, i) => x >= pot4[i] && x - pot4[i] < 10n ** 12n);
console.log(ok ? "PASS" : "FAIL");
process.exit(ok ? 0 : 1);
