// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @notice Account reads for an inverse token, normalised so the token never deals in raw
/// HyperCore decimals. USD amounts are 1e6 (USDC units), prices and position size are 1e18.
/// signedNotionalUsd and signedPositionSize are negative for a short.
/// accountEquityUsd is the single equity source of truth (margin summary account value,
/// which already nets PnL and settled funding) so funding is never subtracted twice.
/// coreCashUsd is the USDC cash balance visible on HyperCore; the token uses its
/// increase as evidence that an EVM-to-Core transfer landed. withdrawableUsd caps
/// Core-to-EVM withdrawals so a cash refill cannot strip the short's margin.
/// See SPEC section 11 Q2 Q3.
interface IHyperCoreAccountReader {
    struct AccountState {
        int256 signedNotionalUsd;
        int256 signedPositionSize;
        int256 accountEquityUsd;
        uint256 coreCashUsd;
        uint256 withdrawableUsd;
        uint256 markPx;
        uint256 spotPx;
        uint64 coreTime;
    }

    function accountState(address user, uint32 perpAsset, uint32 perpDexIndex)
        external
        view
        returns (AccountState memory);
}
