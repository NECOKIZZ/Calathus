# HyperCore config

Addresses and chain ids live in `hypercore-addresses.json`. Sources: hyper-evm-lib
`HLConstants.sol` (MIT, verified 19 Dec 2026) and Circle's docs for the mainnet
CoreDepositWallet. Re-verify against those sources before any mainnet deploy; do not
trust this file over them.

Chains: HyperEVM mainnet 999, testnet 998. Elysium mainnet 99901, testnet 99801.
CoreWriter is `0x3333...3333` on both HyperEVM networks. USDC goes into HyperCore
through Circle's CoreDepositWallet `deposit(amount, spot)`; never send USDC to
CoreWriter, it is lost.

## Example market: xyz:NVDA

One `HyperCoreAccountReader` per inverse token, configured for one market:

| Field | Value | Why |
|---|---|---|
| `perpReadIndex` | 10002 | dexIndex 1 (xyz) * 10000 + indexInMeta 2. This is what position2/markPx/perpAssetInfo take. |
| `perpAssetId` | 110002 | 100000 + read index on a builder dex (on the main dex, dex 0, the asset id is the read index itself). Orders and bbo only. Passing it to a read reverts on chain; passing it to `accountState` reverts `BadMarketConfig`. |
| `perpDexIndex` | 1 | xyz. accountMarginSummary is per dex. |
| `perpSzDecimals` | 3 | From xyz meta; also asserted by `verifyMarket()` against perpAssetInfo. |
| `spotPairIndex` | 702 | NVDAX/USDC. Use `type(uint32).max` for no spot leg (spotPx reads 0, tracking spot check skips). |
| `spotSzDecimals` | 2 | NVDAX base token (spotPxDecimals 6 = 8 - 2, as in `contracts/probe/HyperEvmProbe.sol`). Asserted by `verifyMarket()` against tokenInfo. |
| `expectedCoin` | `"xyz:NVDA"` | Asserted by `verifyMarket()` at deploy time. |
| `spotBaseToken` | `"NVDAX"` | Base token of the spot pair. `verifyMarket()` asserts spotInfo's quote token is USDC (index 0) and tokenInfo names this base with `spotSzDecimals`. Empty only with no spot pair. |

Wiring rule: `InverseToken.perpAsset` must be set to the **read index** (10002), because
the token passes it straight to `reader.accountState`. The reader enforces this.

Building entries: `node scripts/inverse-markets.mjs [--testnet] [--write] NVDA[:NVDAX] …` reads
perpDexs, the xyz dex's meta and spotMeta from the info API and prints (or, with `--write`, saves)
the entries above, with the ids worked out as in this table. It rebuilds the mainnet iNVDA entry
exactly. The testnet list is still empty: fill it with `--testnet --write` from a machine that can
reach `api.hyperliquid-testnet.xyz`, then rehearse.

Deploy flow: deploy reader, call `verifyMarket()` (must return true), then deploy/wire
the inverse token. Keep the token in standard (disabled) abstraction mode.

Check a live account against the info API any time, read-only:

```
node scripts/account-reader-probe.mjs [userAddress] [--testnet]
```

## Elysium go-live swap

Update 24 Dec 2026: the flip happened. On testnet 99801 the EL1Read precompiles answer at
the same addresses as HyperEVM's L1Read with the same raw encoding (oraclePx(0) raw ~603k
moving, SOL szDecimals 2; markPx, spotPx, bbo, spotBalance, accountMarginSummary,
position2, coreUserExists and l1BlockNumber all answer). Mainnet 99901 still returns
empty for all of them, and builder-dex reads (index 10002, xyz:NVDA) revert empty on
testnet: stock-perp references and builder-dex inverse-token accounts are not served yet.
No address/ABI is published, so scaling is assumed to mirror HyperEVM (perp 6 - szDecimals
decimals, spot 8 - szDecimals) until Kinetiq publishes; magnitudes measured match.

`contracts/hypercore/ElysiumL1Reader.sol` is the swap: `IHyperCoreReader` market reads
direct from the precompiles, `IElysiumAccountReader` account reads delegated to a
market-bound `HyperCoreAccountReader`, builder-dex configs refused explicitly
(`BuilderDexNotServed`), wrong-chain deploys refused, `isLive()` probes a real market
read. Etch-tested in `test/ElysiumL1Reader.t.sol`. The stub stays for chains where the
precompile is not live yet.

Still to do before trusting it with money or wiring the deploy:

1. Re-verify every field against the published ABI when it lands, and reconcile a real
   account read on 99801 against the Hyperliquid info API.
2. Point the Elysium basket deploy at `ElysiumL1Reader` (one `setReader` call on the
   adapter) and check `isLive()` in the deploy script. Keep `hasRef` off for stocks
   until builder-dex oracle reads answer.
3. When builder reads flip live, relax the `BuilderDexNotServed` guard after
   re-measuring index rules on Elysium itself.

Update 25 Dec 2026: the official EL1Read spec is published (elysium.kinetiq.xyz/docs/el1read,
24 Dec) and builder reads serve on testnet: index 10000 is test:ABC (szDecimals 0, oracle raw
1,000,000, mark raw 1,005,128), position2 and dex-1 margin summary answer, while 10001/10002
revert as nonexistent. The `BuilderDexNotServed` guard is removed; nonexistent indices fail
closed as `PrecompileFailed`, and freshness now goes through `requireLive(2000)` at 0xE15.
`refAsset` in the price adapter is a perp READ index (xyz:NVDA = 10002), never the unified
asset id (110002); switching between the pushed and precompile readers means reconfiguring
`refAsset`/`refPxDecimals`, since the pushed reader's keys are the spot index today. Mainnet
99901 still returns empty for every read. Still outstanding before money: reconcile a real
account read against the info API, and only enable `hasRef` for a stock where that stock's
perp market exists in the environment (testnet has test:ABC, not xyz stocks).
