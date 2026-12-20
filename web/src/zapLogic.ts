// Pure basket-buy rules with no chain, wallet or browser imports, so they can be unit tested with
// plain node. onchain.ts does the reading and the transactions and uses these rules.

/** Which legs have no price a buy can use. A stock needs the adapter to say its price is good. An
 *  i token only needs a NAV: one that is settling a transfer reads as not usable for minting, but its
 *  number is still its NAV estimate, and a basket buy waits for the token to reopen anyway. */
export function unpricedLegs(tokens: string[], prices: { px: bigint; ok: boolean }[], isInverse: (t: string) => boolean): string[] {
  return tokens.filter((t, i) => prices[i].px === 0n || (!isInverse(t) && !prices[i].ok));
}

/** The fewest shares a waiting basket buy should accept. `legValuesWad` is each leg's holdings at the
 *  adapter's prices (1e18 dollars), so it sums to the basket's value and value / supply is its NAV
 *  per share on chain, i token legs at their own NAV. The dollars after the router's and the
 *  creator's fees buy that many shares, less twice the slippage, which also covers pool fees. */
export function waitingMinShares(p: {
  usdIn: bigint;
  dollarDecimals: number;
  routerFeeBps: number;
  creatorFeeBps: number;
  supply: bigint;
  legValuesWad: bigint[];
  slippageBps: number;
}): bigint {
  const value = p.legValuesWad.reduce((a, x) => a + x, 0n);
  if (value === 0n || p.supply === 0n) return 0n;
  const usdWad = p.usdIn * 10n ** BigInt(18 - p.dollarDecimals);
  const net = (usdWad * BigInt(10_000 - p.routerFeeBps - p.creatorFeeBps)) / 10_000n;
  const expected = (net * p.supply) / value;
  return (expected * BigInt(10_000 - 2 * p.slippageBps)) / 10_000n;
}
