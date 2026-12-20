// i tokens on HyperEVM: buy and sell one on its own.
//
// i tokens live on HyperEVM (scripts/deploy-inverse.mjs writes deployments/hyperevm[.testnet].json),
// whatever chain the rest of the app is showing, so this file has its own HyperEVM client and asks
// the wallet to switch to HyperEVM before a trade.
//
// Buying uses mintOrQueue: it buys at once at NAV, or, while money is moving between HyperEVM and
// Hyperliquid (a few seconds, about 1 buy in 300 in the 19 Dec simulation), the dollars wait in the
// token's buy queue and are filled at the NAV once the money lands. Selling uses redeemUpTo: it pays
// what cash on hand covers now and queues the rest, paid as the agents bring cash back.
import { createPublicClient, defineChain, http, maxUint256, parseAbi, type Address } from "viem";
import { LOCAL, LOCAL_FORK } from "./chains";
import { erc20Abi, run, type OnStep } from "./onchain";
import { walletClient } from "./wallet";

interface HyperEvmDeployment {
  chainId: number;
  usdc: Address;
  inverse: Record<string, { token: Address; stock: string }>;
}

const files = import.meta.glob("../../deployments/hyperevm*.json", { eager: true, import: "default" }) as Record<string, HyperEvmDeployment>;
const pick = (name: string) => files[`../../deployments/${name}.json`] ?? null;

/** Mainnet if deployed, else testnet; a local fork reads the rehearsal file. */
export const HYPER: { dep: HyperEvmDeployment; id: number; name: string; rpc: string; explorer: string } | null = (() => {
  if (LOCAL_FORK) {
    const dep = pick("hyperevm.rehearsal") ?? pick("hyperevm.testnet.rehearsal");
    return dep ? { dep, id: LOCAL.id, name: "HyperEVM (local fork)", rpc: LOCAL.rpc, explorer: "" } : null;
  }
  const main = pick("hyperevm");
  // explorer left empty until one is chosen and checked: the step list then shows bare hashes
  if (main) return { dep: main, id: 999, name: "HyperEVM", rpc: "https://rpc.hyperliquid.xyz/evm", explorer: "" };
  const test = pick("hyperevm.testnet");
  if (test) return { dep: test, id: 998, name: "HyperEVM testnet", rpc: "https://rpc.hyperliquid-testnet.xyz/evm", explorer: "" };
  return null;
})();

export const HYPER_GAS = { name: "HYPE", symbol: "HYPE", decimals: 18 as const };
export const hyperChain = HYPER
  ? defineChain({ id: HYPER.id, name: HYPER.name, nativeCurrency: HYPER_GAS, rpcUrls: { default: { http: [HYPER.rpc] } } })
  : null;
const hyper = hyperChain && HYPER ? createPublicClient({ chain: hyperChain, transport: http(HYPER.rpc) }) : null;

export const inverseAbi = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function seeded() view returns (bool)",
  "function mintsPaused() view returns (bool)",
  "function breakerTripped() view returns (bool)",
  "function woundDown() view returns (bool)",
  "function isFrozen() view returns (bool)",
  "function navPerShareChecked() view returns (uint256 usdWad, bool ok)",
  "function mintOrQueue(uint256 usd, uint256 minShares, address receiver) returns (uint256 shares, uint256 queueId)",
  "function redeemUpTo(uint256 shares, uint256 minPayout, address receiver) returns (uint256 payout, uint256 sharesRedeemed, uint256 sharesQueued)",
  "event MintQueued(uint256 indexed id, address indexed payer, address indexed receiver, uint256 usd)",
  "event RedeemQueued(uint256 indexed id, address indexed owner, address indexed receiver, uint256 shares)",
  "error Paused()",
  "error Frozen()",
  "error Stale()",
  "error NotSeeded()",
  "error HeartbeatMissed()",
  "error InsufficientCash()",
  "error QueueTooSmall(uint256 amount)",
  "error MintTooSmall(uint256 usd)",
  "error TooLittleShares(uint256 shares, uint256 minShares)",
  "error TooLittlePayout(uint256 payout, uint256 minPayout)",
  "error FreshShares(uint256 shares)",
]);

/** What the screen can say about a token right now. */
export type ITokenStatus = "open" | "settling" | "buys-paused" | "seeding" | "closed";

export interface IToken {
  symbol: string; // iNVDA
  stock: string; //  NVDA
  token: Address;
  status: ITokenStatus;
  navUsd: number | null; // dollars per share, null while the price can't be trusted
  held: bigint | null; //   the wallet's shares
}

const NOT_QUEUED = maxUint256; // mintOrQueue's queueId when the buy went through at once

export async function readITokens(me?: Address | null): Promise<IToken[]> {
  if (!HYPER || !hyper) return [];
  const h = hyper;
  const list = Object.entries(HYPER.dep.inverse);
  return Promise.all(
    list.map(async ([symbol, { token, stock }]) => {
      const c = { address: token, abi: inverseAbi } as const;
      const [seeded, paused, breaker, wound, frozen, nav, held] = await Promise.all([
        h.readContract({ ...c, functionName: "seeded" }).catch(() => false),
        h.readContract({ ...c, functionName: "mintsPaused" }).catch(() => true),
        h.readContract({ ...c, functionName: "breakerTripped" }).catch(() => true),
        h.readContract({ ...c, functionName: "woundDown" }).catch(() => false),
        h.readContract({ ...c, functionName: "isFrozen" }).catch(() => false),
        h.readContract({ ...c, functionName: "navPerShareChecked" }).catch(() => [0n, false] as const),
        me ? h.readContract({ ...c, functionName: "balanceOf", args: [me] }).catch(() => null) : Promise.resolve(null),
      ]);
      const status: ITokenStatus = wound ? "closed" : !seeded ? "seeding" : paused || breaker ? "buys-paused" : frozen ? "settling" : "open";
      const [px, ok] = nav;
      return { symbol, stock, token, status, navUsd: ok && px > 0n ? Number(px) / 1e18 : null, held };
    }),
  );
}

export async function hyperUsdcBalance(me: Address): Promise<bigint | null> {
  if (!HYPER || !hyper) return null;
  return hyper.readContract({ address: HYPER.dep.usdc, abi: erc20Abi, functionName: "balanceOf", args: [me] }).catch(() => null);
}

const withSlippage = (x: bigint, slippage: number) => (x * BigInt(Math.round((1 - slippage) * 10_000))) / 10_000n;
const EST_COST = 0.0005; // the 0.05% trade cost kept in the token on a buy

/** Buy shares with USDC (6 decimals). `settling` is true when the buy waits in the token's buy
 *  queue; its minimum then comes from the last trusted price, since it fills a few seconds later. */
export async function buyIToken(t: IToken, usd: bigint, owner: Address, slippage: number, onStep: OnStep): Promise<{ shares: bigint; settling: boolean }> {
  if (!HYPER || !hyper || !hyperChain) throw new Error("i tokens aren't deployed yet.");
  const chain = hyperChain;
  const h = hyper;
  const usdc = HYPER.dep.usdc;
  let shares = 0n;
  let settling = false;
  await run(
    [
      {
        label: "Allow USDC",
        go: async () => {
          const have = await h.readContract({ address: usdc, abi: erc20Abi, functionName: "allowance", args: [owner, t.token] });
          if (have >= usd) return null;
          return walletClient().writeContract({ chain, address: usdc, abi: erc20Abi, functionName: "approve", args: [t.token, maxUint256] });
        },
      },
      {
        label: `Buy ${t.symbol}`,
        go: async () => {
          // simulate once with no minimum to see whether it buys now or waits
          const probe = await h.simulateContract({ account: owner, address: t.token, abi: inverseAbi, functionName: "mintOrQueue", args: [usd, 0n, owner] });
          const [simShares, queueId] = probe.result;
          settling = queueId !== NOT_QUEUED;
          let minShares: bigint;
          if (!settling) {
            minShares = withSlippage(simShares, slippage);
            shares = simShares;
          } else {
            if (!t.navUsd) throw new Error(`${t.symbol}'s price isn't available right now. Try again in a minute.`);
            const expected = ((Number(usd) / 1e6) * (1 - EST_COST)) / t.navUsd;
            minShares = withSlippage(BigInt(Math.floor(expected * 1e18)), slippage * 2);
          }
          return walletClient().writeContract({ chain, address: t.token, abi: inverseAbi, functionName: "mintOrQueue", args: [usd, minShares, owner] });
        },
      },
    ],
    onStep,
    h,
  );
  return { shares, settling };
}

/** Sell shares for USDC. Pays what cash on hand covers now; any rest waits in the sale queue. */
export async function sellIToken(t: IToken, shares: bigint, owner: Address, slippage: number, onStep: OnStep): Promise<{ paidUsd: bigint; queuedShares: bigint }> {
  if (!hyper || !hyperChain) throw new Error("i tokens aren't deployed yet.");
  const chain = hyperChain;
  const h = hyper;
  let paidUsd = 0n;
  let queuedShares = 0n;
  await run(
    [
      {
        label: `Sell ${t.symbol}`,
        go: async () => {
          const sim = await h.simulateContract({ account: owner, address: t.token, abi: inverseAbi, functionName: "redeemUpTo", args: [shares, 0n, owner] });
          const [payout, , queued] = sim.result;
          paidUsd = payout;
          queuedShares = queued;
          // a sale that pays nothing now (all of it waits) must ask for no minimum
          const minPayout = payout > 0n ? withSlippage(payout, slippage) : 0n;
          return walletClient().writeContract({ chain, address: t.token, abi: inverseAbi, functionName: "redeemUpTo", args: [shares, minPayout, owner] });
        },
      },
    ],
    onStep,
    h,
  );
  return { paidUsd, queuedShares };
}
