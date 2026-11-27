// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @notice Live HyperCore market data, as HyperCore stores it. One small interface of our own, so the
/// price adapter never depends on a particular chain's precompile:
///   - `HyperEvmL1Reader` reads HyperEVM's L1Read precompiles (live today, used to prove the logic);
///   - an Elysium reader will read Kinetiq's HyperCore market-data precompile once its ArbOS upgrade
///     ships and the ABI is published. Swapping readers is one owner call on the adapter.
/// Prices are HyperCore's raw integers: a spot price has (8 - szDecimals of the base token) decimals,
/// a perp price has (6 - szDecimals). The adapter is configured with those decimals per market.
/// Every read carries the HyperCore time (unix seconds) it was derived from. A reader reverts when it
/// can't answer; the adapter treats a revert as "no usable price".
interface IHyperCoreReader {
    /// @notice Spot price of a spot pair (by spot pair index, e.g. 702 for NVDAX/USDC).
    function spotPx(uint32 spotIndex) external view returns (uint64 px, uint64 coreTime);

    /// @notice Best bid and best ask of a spot pair's order book.
    function spotBbo(uint32 spotIndex) external view returns (uint64 bid, uint64 ask, uint64 coreTime);

    /// @notice Oracle price of a perp (by asset id; builder-deployed perps use 100000 + dex * 10000 + index).
    function oraclePx(uint32 perpAsset) external view returns (uint64 px, uint64 coreTime);
}
