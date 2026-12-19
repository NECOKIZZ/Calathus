// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @notice Account reads for an inverse token, normalised so the token never deals in raw
/// HyperCore decimals. USD amounts are 1e6 (USDC units), prices 1e18.
/// signedNotionalUsd is negative for a short. accountEquityUsd is the single equity
/// source of truth (margin summary account value, which already nets PnL and settled
/// funding) so funding is never subtracted twice. See SPEC section 11 Q2 Q3.
interface IHyperCoreAccountReader {
    struct AccountState {
        int256 signedNotionalUsd;
        int256 accountEquityUsd;
        uint256 markPx;
        uint256 spotPx;
        uint64 coreTime;
    }

    function accountState(address user, uint32 perpAsset, uint32 perpDexIndex)
        external
        view
        returns (AccountState memory);
}
