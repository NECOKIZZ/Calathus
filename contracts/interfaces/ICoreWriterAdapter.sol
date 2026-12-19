// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @notice Narrow write adapter. The token contract is the Hyperliquid account, there is
/// no trading key. A production adapter encodes CoreWriter actions, tests mock fills.
/// Amounts are USD notional in 1e6 units.
interface ICoreWriterAdapter {
    function increaseShort(uint256 usdNotional) external;
    function decreaseShort(uint256 usdNotional) external;
    function adjustShort(int256 deltaUsdNotional) external;
}
