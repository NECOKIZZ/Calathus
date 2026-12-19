// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @notice The CoreWriter seam. The inverse token contract itself calls this, so
/// CoreWriter treats the token's address as the Hyperliquid account (SPEC section 6).
/// There is deliberately no separate adapter contract in the order path: an adapter
/// would become the account that owns the position.
///
/// The byte encoding below is the token's internal, mockable action format for this
/// round. The real CoreWriter precompile address and wire encoding are not in this
/// PR; a production deployment points `coreWriter` at that precompile and replaces
/// this encoding with the published one. Nothing here claims to be that encoding.
///
/// WARNING on USDC movement (re-review finding E): production USDC must go to
/// its HyperCore system address, then move into the builder dex's perp margin
/// with the matching CoreWriter action, with arrival proven on that dex's
/// balance. Sending production USDC to CoreWriter itself would lose the funds.
/// The mock seam in InverseOps sends USDC to the mock writer only so tests can
/// hold and release it; that destination must not survive into production.
interface ICoreWriter {
    function sendRawAction(bytes calldata action) external;
}

library CoreWriterActions {
    uint8 internal constant ORDER = 1;
    uint8 internal constant USD_TO_CORE = 2;
    uint8 internal constant USD_FROM_CORE = 3;

    /// @param cloid Client order id the keeper uses with Hyperliquid's orderStatus API.
    /// @param deltaShortUsd Signed change to the short's magnitude, USD 1e6:
    ///        positive increases the short (sell), negative cuts it (buy back).
    /// @param priceLimitPx Worst acceptable fill price, 1e18. IOC: fill at or
    ///        better than this, otherwise cancel. Never a market order with no limit.
    function encodeOrder(uint128 cloid, uint32 perpAsset, int256 deltaShortUsd, uint256 priceLimitPx)
        internal
        pure
        returns (bytes memory)
    {
        return abi.encode(ORDER, cloid, perpAsset, deltaShortUsd, priceLimitPx, uint256(0));
    }

    function encodeUsdTransfer(bool toCore, uint256 usd) internal pure returns (bytes memory) {
        return abi.encode(toCore ? USD_TO_CORE : USD_FROM_CORE, uint128(0), uint32(0), int256(0), uint256(0), usd);
    }

    function decode(bytes calldata action)
        internal
        pure
        returns (uint8 kind, uint128 cloid, uint32 perpAsset, int256 deltaShortUsd, uint256 priceLimitPx, uint256 usd)
    {
        return abi.decode(action, (uint8, uint128, uint32, int256, uint256, uint256));
    }
}
