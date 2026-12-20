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

Elysium is the centre of the project, but its EL1Read precompile does not serve data yet:
on testnet 99801 market-data reads revert `EL1ReadUnavailable(2)` (checked 19 Dec 2026),
mainnet 99901 has none, and no address/ABI is published. So the Elysium side ships as
`ElysiumAccountReaderStub` behind `IElysiumAccountReader` (`isLive()` false, reads revert).

When Kinetiq publishes the precompile and it answers on 99801:

1. Write `contracts/hypercore/ElysiumAccountReader.sol` implementing
   `IElysiumAccountReader` with the same scaling as `HyperCoreAccountReader`
   (spot total / 100, accountValue passthrough, szi * markRaw notional, 1e18 prices).
   This is the one new file; nothing that consumes `AccountState` changes.
2. Fork/etch-test it against the published ABI, then read a real account on 99801 and
   reconcile against the Hyperliquid info API before trusting it.
3. Point the Elysium basket deploy at the new adapter instead of the stub and check
   `isLive()` returns true in the deploy script.
4. Keep the stub in the tree for chains where the precompile is not live yet.

A daily watch polls Elysium testnet for the oracle read flipping from revert to a price;
when it flips, that is the trigger to do the swap above.
