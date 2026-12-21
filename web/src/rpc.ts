// How the app talks to public RPCs. Hyperliquid's (HyperEVM and its testnet) rate-limits each visitor
// by IP, and a page that reads seven iTokens field by field quickly hits "Request exceeds defined
// limit". So: calls made in the same moment go out as one HTTP request (JSON-RPC batch), contract
// reads go through Multicall3 where the chain has it, and a refused request is retried with growing
// pauses (viem retries rate limits and server errors; 0.5 s, then 1 s, 2 s and so on).
import { http } from "viem";

/** Multicall3, deployed at this address on Robinhood Chain, Base, HyperEVM and HyperEVM testnet. */
export const MULTICALL3 = "0xcA11bde05977b3631167028862bE2a173976CA11" as const;

export const rpcTransport = (url: string) => http(url, { batch: { batchSize: 50, wait: 20 }, retryCount: 6, retryDelay: 500 });

/** Client options that batch reads through Multicall3, for a chain that has it. */
export const multicallBatch = { batch: { multicall: { wait: 20 } } } as const;
