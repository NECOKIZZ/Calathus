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
import { createPublicClient, defineChain, maxUint256, parseAbi, type Address } from "viem";
import { MULTICALL3, multicallBatch, rpcTransport } from "./rpc";
import { buyResult, sellResult } from "./itokenLogic";
import { LOCAL, LOCAL_FORK } from "./chains";
import { erc20Abi, run, type OnStep } from "./onchain";
import { walletClient } from "./wallet";

interface HyperEvmDeployment {
  chainId: number;
  usdc: Address;
  inverse: Record<string, { token: Address; stock: string; deployBlock?: number }>;
  /** HypeMinter: buy an iToken with HYPE in one transaction (scripts/deploy-hype-minter.mjs). */
  hypeMinter?: Address;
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
  ? defineChain({ id: HYPER.id, name: HYPER.name, nativeCurrency: HYPER_GAS, rpcUrls: { default: { http: [HYPER.rpc] } }, ...(LOCAL_FORK ? {} : { contracts: { multicall3: { address: MULTICALL3 } } }) })
  : null;
export const hyper = hyperChain && HYPER ? createPublicClient({ chain: hyperChain, transport: rpcTransport(HYPER.rpc), ...(LOCAL_FORK ? {} : multicallBatch) }) : null;

export const inverseAbi = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function totalSupply() view returns (uint256)",
  "function seeded() view returns (bool)",
  "function mintsPaused() view returns (bool)",
  "function breakerTripped() view returns (bool)",
  "function woundDown() view returns (bool)",
  "function isFrozen() view returns (bool)",
  "function navPerShareChecked() view returns (uint256 usdWad, bool ok)",
  "function mintOrQueue(uint256 usd, uint256 minShares, address receiver) returns (uint256 shares, uint256 queueId)",
  "function redeemUpTo(uint256 shares, uint256 minPayout, address receiver) returns (uint256 payout, uint256 sharesRedeemed, uint256 sharesQueued)",
  "function quickSharesOf(address) view returns (uint256)",
  "function cancelMint(uint256 id)",
  "function mintQueueHead() view returns (uint256)",
  "function mintQueueLength() view returns (uint256)",
  "function mintQueue(uint256) view returns (address payer, address receiver, uint128 usd, uint64 requestedAt, bool done, uint256 minShares)",
  "event MintQueued(uint256 indexed id, address indexed payer, address indexed receiver, uint256 usd)",
  "event Minted(address indexed payer, address indexed receiver, uint256 usd, uint256 shares, uint256 tradeCost)",
  "event Redeemed(address indexed owner, address indexed receiver, uint256 shares, uint256 payout, uint256 exitFee, uint256 lowCashFee, uint256 tradeCost)",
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
  "error NotOwner()",
  "error AlreadyDone()",
  "error NotDue()",
]);

/** What the screen can say about a token right now. */
export type ITokenStatus = "open" | "settling" | "buys-paused" | "seeding" | "closed";

export interface IToken {
  symbol: string; // iNVDA
  stock: string; //  NVDA
  token: Address;
  status: ITokenStatus;
  navUsd: number | null; // dollars per share, null while the price can't be trusted
  lastNavUsd: number | null; // the same reading while money settles: shown, never traded on
  supply: number | null; // shares in circulation
  held: bigint | null; //   the wallet's shares
  fresh: bigint | null; //  of those, the ones that are still fresh (quick-resale charge)
}

const NOT_QUEUED = maxUint256; // mintOrQueue's queueId when the buy went through at once

/** Shares in circulation: everything minted (seed and buys) minus everything redeemed. 18 decimals. */
export async function iTokenSupply(token: Address): Promise<number | null> {
  if (!hyper) return null;
  try {
    const n = await hyper.readContract({ address: token, abi: inverseAbi, functionName: "totalSupply" });
    return Number(n) / 1e18;
  } catch {
    return null;
  }
}

/** Every iToken's state. A read that fails (the public RPC rate-limits, or times out) never stands in
 *  for an answer: a token whose state reads didn't all come back keeps its previous reading
 *  (`prev`), so a live token never flips back to "seeding" or "not live yet" on one bad read. A token
 *  with no previous reading and a failed read is left out until a read succeeds. */
export async function readITokens(me?: Address | null, prev: IToken[] = []): Promise<IToken[]> {
  if (!HYPER || !hyper) return [];
  const h = hyper;
  const list = Object.entries(HYPER.dep.inverse);
  const FAIL = Symbol("fail");
  const got = await Promise.all(
    list.map(async ([symbol, { token, stock }]) => {
      const c = { address: token, abi: inverseAbi } as const;
      const r = <T,>(p: Promise<T>) => p.catch(() => FAIL as typeof FAIL);
      const [seeded, paused, breaker, wound, frozen, nav, supply, held, fresh] = await Promise.all([
        r(h.readContract({ ...c, functionName: "seeded" })),
        r(h.readContract({ ...c, functionName: "mintsPaused" })),
        r(h.readContract({ ...c, functionName: "breakerTripped" })),
        r(h.readContract({ ...c, functionName: "woundDown" })),
        r(h.readContract({ ...c, functionName: "isFrozen" })),
        r(h.readContract({ ...c, functionName: "navPerShareChecked" })),
        r(h.readContract({ ...c, functionName: "totalSupply" })),
        me ? r(h.readContract({ ...c, functionName: "balanceOf", args: [me] })) : Promise.resolve(null),
        me ? r(h.readContract({ ...c, functionName: "quickSharesOf", args: [me] })) : Promise.resolve(null),
      ]);
      const before = prev.find((x) => x.symbol === symbol) ?? null;
      if ([seeded, paused, breaker, wound, frozen, nav, supply].some((x) => x === FAIL)) {
        // keep the last good reading, with fresh holdings if those came back
        return before ? { ...before, held: held === FAIL ? before.held : held, fresh: fresh === FAIL ? before.fresh : fresh } : null;
      }
      const status: ITokenStatus = wound ? "closed" : !seeded ? "seeding" : paused || breaker ? "buys-paused" : frozen ? "settling" : "open";
      const [px, ok] = nav as readonly [bigint, boolean];
      const lastNavUsd = seeded && px > 0n ? Number(px) / 1e18 : (before?.lastNavUsd ?? null);
      return {
        symbol,
        stock,
        token,
        status,
        navUsd: ok && seeded && px > 0n ? Number(px) / 1e18 : null,
        lastNavUsd,
        supply: Number(supply as bigint) / 1e18,
        held: held === FAIL ? (before?.held ?? null) : (held as bigint | null),
        fresh: fresh === FAIL ? (before?.fresh ?? null) : (fresh as bigint | null),
      } satisfies IToken;
    }),
  );
  return got.filter((x): x is IToken => x !== null);
}

export async function hyperUsdcBalance(me: Address): Promise<bigint | null> {
  if (!HYPER || !hyper) return null;
  return hyper.readContract({ address: HYPER.dep.usdc, abi: erc20Abi, functionName: "balanceOf", args: [me] }).catch(() => null);
}

const withSlippage = (x: bigint, slippage: number) => (x * BigInt(Math.round((1 - slippage) * 10_000))) / 10_000n;
const EST_COST = 0.0005; // the 0.05% trade cost kept in the token on a buy

const hypeMinterAbi = parseAbi([
  "function buyWithHype(address itoken, uint256 minUsdc, uint256 minShares, address receiver) payable returns (uint256 usdcOut, uint256 shares)",
  "error TooLittleUsdc(uint256 got, uint256 min)",
  "error NotListed(address itoken)",
]);

/** Whether iTokens can be bought with HYPE here (a HypeMinter is deployed). */
export const HYPE_BUYS = !!HYPER?.dep.hypeMinter;

/** Your HYPE on HyperEVM. */
export async function hyperHypeBalance(me: Address): Promise<bigint | null> {
  if (!hyper) return null;
  return hyper.getBalance({ address: me }).catch(() => null);
}

/** Buy shares with HYPE (18 decimals): sold for USDC in one pool, then minted at NAV, in one
 *  transaction. The minimums come from a simulation, less the slippage. While the token is settling
 *  a transfer its mint is closed and a HYPE buy fails (USDC buys wait in its queue instead). */
export async function buyITokenWithHype(t: IToken, hype: bigint, owner: Address, slippage: number, onStep: OnStep): Promise<{ shares: bigint }> {
  if (!HYPER?.dep.hypeMinter || !hyper || !hyperChain) throw new Error("Minting iTokens with HYPE isn't open yet.");
  const chain = hyperChain;
  const h = hyper;
  const minter = HYPER.dep.hypeMinter;
  let shares = 0n;
  await run(
    [
      {
        label: `Mint ${t.symbol} with HYPE`,
        go: async () => {
          const sim = await h.simulateContract({ account: owner, address: minter, abi: hypeMinterAbi, functionName: "buyWithHype", args: [t.token, 0n, 0n, owner], value: hype });
          const [usdcOut, s] = sim.result;
          shares = s;
          return walletClient().writeContract({ chain, account: owner, address: minter, abi: hypeMinterAbi, functionName: "buyWithHype", args: [t.token, withSlippage(usdcOut, slippage), withSlippage(s, slippage), owner], value: hype });
        },
      },
    ],
    onStep,
    h,
  );
  return { shares };
}

/** Buy shares with USDC (6 decimals). `settling` is true when the buy waits in the token's buy
 *  queue (read from the receipt); its minimum then comes from the last trusted price, since it
 *  fills a few seconds later. */
export async function buyIToken(t: IToken, usd: bigint, owner: Address, slippage: number, onStep: OnStep): Promise<{ shares: bigint; settling: boolean; queueId: bigint | null }> {
  if (!HYPER || !hyper || !hyperChain) throw new Error("iTokens aren't deployed yet.");
  const chain = hyperChain;
  const h = hyper;
  const usdc = HYPER.dep.usdc;
  const receipts = await run(
    [
      {
        label: "Allow USDC",
        go: async () => {
          const have = await h.readContract({ address: usdc, abi: erc20Abi, functionName: "allowance", args: [owner, t.token] });
          if (have >= usd) return null;
          // one standing approval, as in approveStep (onchain.ts)
          return walletClient().writeContract({ chain, address: usdc, abi: erc20Abi, functionName: "approve", args: [t.token, maxUint256] });
        },
      },
      {
        label: `Mint ${t.symbol}`,
        go: async () => {
          // simulate once with no minimum to see whether it buys now or waits
          const probe = await h.simulateContract({ account: owner, address: t.token, abi: inverseAbi, functionName: "mintOrQueue", args: [usd, 0n, owner] });
          const [simShares, queueId] = probe.result;
          let minShares: bigint;
          if (queueId === NOT_QUEUED) {
            minShares = withSlippage(simShares, slippage);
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
  const r = buyResult(receipts[receipts.length - 1], t.token, owner);
  return { shares: r.shares, settling: r.queueId !== null, queueId: r.queueId };
}

/** Sell shares for USDC. Pays what cash on hand covers now; any rest waits in the sale queue. */
export async function sellIToken(t: IToken, shares: bigint, owner: Address, slippage: number, onStep: OnStep): Promise<{ paidUsd: bigint; queuedShares: bigint }> {
  if (!hyper || !hyperChain) throw new Error("iTokens aren't deployed yet.");
  const chain = hyperChain;
  const h = hyper;
  const receipts = await run(
    [
      {
        label: `Redeem ${t.symbol}`,
        go: async () => {
          const sim = await h.simulateContract({ account: owner, address: t.token, abi: inverseAbi, functionName: "redeemUpTo", args: [shares, 0n, owner] });
          const [payout] = sim.result;
          // a sale that pays nothing now (all of it waits) must ask for no minimum
          const minPayout = payout > 0n ? withSlippage(payout, slippage) : 0n;
          return walletClient().writeContract({ chain, address: t.token, abi: inverseAbi, functionName: "redeemUpTo", args: [shares, minPayout, owner] });
        },
      },
    ],
    onStep,
    h,
  );
  return sellResult(receipts[receipts.length - 1], t.token, owner);
}

export interface WaitingMint {
  id: bigint;
  usd: bigint; //       USDC, 6 decimals
  queuedAt: number; //  unix seconds
  reclaimAt: number; // unix seconds: the buyer can take it back from then
}

const MINT_CANCEL_AFTER = 3600; // InverseToken.MINT_CANCEL_AFTER, 1 hour
const PAGE = 100;

/** The wallet's buys of `t` still waiting in its buy queue, read from the chain (so they show after a
 *  reload), the whole queue from its head, a page at a time. */
export async function waitingMints(t: IToken, owner: Address): Promise<WaitingMint[]> {
  if (!hyper) return [];
  const h = hyper;
  const c = { address: t.token, abi: inverseAbi } as const;
  const [head, len] = await Promise.all([h.readContract({ ...c, functionName: "mintQueueHead" }), h.readContract({ ...c, functionName: "mintQueueLength" })]);
  const out: WaitingMint[] = [];
  for (let from = head; from < len; from += BigInt(PAGE)) {
    const ids: bigint[] = [];
    for (let i = from; i < len && i < from + BigInt(PAGE); i++) ids.push(i);
    const rows = await Promise.all(ids.map((id) => h.readContract({ ...c, functionName: "mintQueue", args: [id] })));
    rows.forEach(([payer, , usd, requestedAt, done], k) => {
      if (!done && payer.toLowerCase() === owner.toLowerCase())
        out.push({ id: ids[k], usd, queuedAt: Number(requestedAt), reclaimAt: Number(requestedAt) + MINT_CANCEL_AFTER });
    });
  }
  return out;
}

/** Take back a buy still waiting an hour after it was sent (the payer only). */
export async function reclaimMint(t: IToken, id: bigint, owner: Address, onStep: OnStep) {
  if (!hyper || !hyperChain) throw new Error("iTokens aren't deployed yet.");
  const chain = hyperChain;
  const h = hyper;
  await run(
    [
      {
        label: "Take your USDC back",
        go: async () => {
          await h.simulateContract({ account: owner, address: t.token, abi: inverseAbi, functionName: "cancelMint", args: [id] });
          return walletClient().writeContract({ chain, address: t.token, abi: inverseAbi, functionName: "cancelMint", args: [id] });
        },
      },
    ],
    onStep,
    h,
  );
}
