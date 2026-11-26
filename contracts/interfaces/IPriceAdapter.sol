// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @notice USD price of a stock token, for checks that need one (creating a basket, later the
/// Rebalancer, the League and leverage). Minting and redeeming a basket never read it.
interface IPriceAdapter {
    /// @return usdWad USD value of one whole token (10**decimals raw units), 18 decimals. For bStocks this
    ///         is per RAW token: the share price × the token's uiMultiplier.
    /// @return ok false if the price is stale, paused or unknown
    function priceOf(address token) external view returns (uint256 usdWad, bool ok);
}
