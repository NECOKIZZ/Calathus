// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @notice Account reads for an inverse token, normalised so the token never deals in raw
/// HyperCore decimals. USD amounts are 1e6 (USDC units), prices and position size are 1e18.
/// signedNotionalUsd and signedPositionSize are negative for a short.
/// accountEquityUsd is the single equity source of truth: the token's HyperCore SPOT
/// USDC plus its account value on the perp dex (which already nets PnL and settled
/// funding), so funding is never subtracted twice and USDC parked in spot is never
/// missed. Bounce's leveraged tokens count spot plus perp USDC the same way.
/// coreCashUsd is the token's HyperCore SPOT USDC ONLY, never the perp dex balance.
/// The token uses its rise (EVM to Core) and fall (Core to EVM) as evidence that a
/// transfer landed. Realised PnL and funding settle in the perp balance, so with
/// spot-only coreCash they can never be mistaken for a transfer landing (audit
/// finding 2). This needs the production wiring to move USDC in two steps, as
/// Bounce does: margin moves between the perp dex and spot as its own step, and a
/// Core-to-EVM transit starts only once spot already holds the USDC. withdrawableUsd
/// caps Core-to-EVM withdrawals so a cash refill cannot strip the short's margin.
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
