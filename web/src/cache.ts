// A small read-through cache in localStorage: a page draws the last answer it had at once and
// refreshes it in the background (stale-while-revalidate), so a return visit opens without waiting
// on the chain. Keyed by chain, so testnet and mainnet never mix. Bigints survive the round trip.
import { CURRENT } from "./chains";

const k = (key: string) => `calathus:${CURRENT.key}:${key}`;

export function readCache<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(k(key));
    if (!raw) return null;
    return JSON.parse(raw, (_, v) =>
      v && typeof v === "object" && "__b" in v ? BigInt(v.__b) : v,
    ) as T;
  } catch {
    return null;
  }
}

export function writeCache(key: string, value: unknown) {
  try {
    localStorage.setItem(
      k(key),
      JSON.stringify(value, (_, v) =>
        typeof v === "bigint" ? { __b: v.toString() } : v,
      ),
    );
  } catch {
    // storage full or blocked: the page still works, it just reloads from the chain next time
  }
}
