// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @notice Account reads for an inverse token, in USDC units (1e6) and 1e18 prices.
/// NAV follows Bounce's LeveragedToken (github.com/bounce-tech/bounce-smart-contracts, MIT):
/// EVM USDC + USDC bridged this L1 block + HyperCore spot USDC + perp account value.
///
/// Production reader, same reads as Bounce's HyperliquidHandler:
/// - spotUsdcUsd: spotBalance precompile (0x801) for token 0, scaled from 8 to 6 decimals.
/// - perpAccountValueUsd: accountMarginSummary precompile (0x80F) for the token's perp dex
///   index; accountValue already nets unrealised PnL and settled funding, so funding is
///   never subtracted twice. ntlPos gives the notional.
/// - signedNotionalUsd: negative for a short, from the position precompile's size times mark.
/// - markPx, spotPx: the perp mark and the normal spot token's price. Mind the trap found on
///   chain on 19 Dec 2026: for xyz NVDA the read index is 10002, not the asset id 110002.
/// - coreTime: HyperCore block time of the reading; l1Block: l1BlockNumber precompile (0x809).
/// Keep the token in standard abstraction mode: unified accounts report equity differently.
interface IHyperCoreAccountReader {
    struct AccountState {
        int256 signedNotionalUsd;
        int256 perpAccountValueUsd;
        uint256 spotUsdcUsd;
        uint256 markPx;
        uint256 spotPx;
        uint64 coreTime;
        uint64 l1Block;
    }

    function accountState(address user, uint32 perpAsset, uint32 perpDexIndex)
        external
        view
        returns (AccountState memory);

    /// coreUserExists precompile (0x810). API wallets can only be added once the account exists.
    function coreUserExists(address user) external view returns (bool);
}
