// How the app talks to public RPCs. Hyperliquid's (HyperEVM and its testnet) rate-limits each visitor
// by IP, and a page that reads seven iTokens field by field quickly hits "Request exceeds defined
// limit". So: calls made in the same moment go out as one HTTP request (JSON-RPC batch), contract
// reads go through Multicall3 where the chain has it, and a refused request is retried with growing
// pauses (viem retries rate limits and server errors; 0.5 s, then 1 s, 2 s and so on).
import { http } from "viem";

/** Multicall3, deployed at this address on Robinhood Chain, Base, HyperEVM and HyperEVM testnet. */
export const MULTICALL3 = "0xcA11bde05977b3631167028862bE2a173976CA11" as const;

export const rpcTransport = (url: string) =>
  http(url, {
    batch: { batchSize: 50, wait: 20 },
    retryCount: 6,
    retryDelay: 500,
  });

/** Client options that batch reads through Multicall3, for a chain that has it. */
export const multicallBatch = { batch: { multicall: { wait: 20 } } } as const;

// While a transaction goes through, the page's own polling stands aside so the wallet's calls (gas
// price, estimate, send) aren't the ones the public RPC refuses. Polling also skips hidden tabs.
let busy = 0;
export const txStart = () => void busy++;
export const txEnd = () => void (busy = Math.max(0, busy - 1));
export const pollPaused = () =>
  busy > 0 || (typeof document !== "undefined" && document.hidden);
/** setInterval that skips its tick while a transaction runs or the tab is hidden. */
export const poll = (f: () => unknown, ms: number) =>
  setInterval(() => void (pollPaused() || f()), ms);

/** The public RPC's "too many requests" answer, however the wallet or viem wraps it. */
export function isRateLimit(e: unknown): boolean {
  const parts: string[] = [];
  for (
    let x = e as
        | {
            message?: string;
            shortMessage?: string;
            details?: string;
            cause?: unknown;
          }
        | undefined,
      i = 0;
    x && i < 6;
    x = x.cause as typeof x, i++
  )
    parts.push(
      String(x.shortMessage ?? ""),
      String(x.message ?? ""),
      String(x.details ?? ""),
    );
  return /rate.?limit|exceeds defined limit|too many requests|\b429\b/i.test(
    parts.join(" "),
  );
}

/** Runs `f` again after 2, 4 and 8 seconds when the RPC refuses it for load. */
export async function retryRateLimit<T>(
  f: () => Promise<T>,
  waits = [2000, 4000, 8000],
): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await f();
    } catch (e) {
      if (i >= waits.length || !isRateLimit(e)) throw e;
      await new Promise((r) => setTimeout(r, waits[i]));
    }
  }
}
