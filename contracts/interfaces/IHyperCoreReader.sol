// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @notice Live HyperCore market data, as HyperCore stores it. One small interface of our own, so the
/// price adapter never depends on a particular chain's precompile:
///   - `HyperEvmL1Reader` reads HyperEVM's L1Read precompiles (live today, used to prove the logic);
///   - `ElysiumL1Reader` reads Kinetiq's EL1Read precompiles (live on testnet 99801, spec
///     published 24 Dec 2026). Swapping readers is one owner call on the adapter.
/// Prices are HyperCore's raw integers: a spot price has (8 - szDecimals of the base token) decimals,
/// a perp price has (6 - szDecimals). The adapter is configured with those decimals per market.
/// Every read carries the HyperCore time (unix seconds) it was derived from. A reader reverts when it
/// can't answer; the adapter treats a revert as "no usable price".
interface IHyperCoreReader {
    /// @notice Spot price of a spot pair (by spot pair index, e.g. 702 for NVDAX/USDC).
    function spotPx(uint32 spotIndex) external view returns (uint64 px, uint64 coreTime);

    /// @notice Best bid and best ask of a spot pair's order book.
    function spotBbo(uint32 spotIndex) external view returns (uint64 bid, uint64 ask, uint64 coreTime);

    /// @notice Oracle price of a perp by READ index: main dex below 10000, builder dex d at
    /// d * 10000 + index (xyz:NVDA = 10002). Not the unified asset id (110002), which is for
    /// orders and bbo; passing it here names a different market. PushedHyperCoreReader is the
    /// exception: its keys are whatever the adapter's refAsset names, so switching between
    /// pushed and precompile readers means reconfiguring refAsset and refPxDecimals too.
    function oraclePx(uint32 perpIndex) external view returns (uint64 px, uint64 coreTime);
}
