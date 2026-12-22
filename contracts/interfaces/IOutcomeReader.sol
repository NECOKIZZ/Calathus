// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @notice What an outcome market needs to know about HyperCore, in HyperCore's own units.
/// Measured on HyperEVM testnet on 22 Dec 2026 (scripts/hip4-probe.mjs, docs/HIP4.md):
/// - An outcome side has encoding 10 * outcome + side and order/asset id 100_000_000 + encoding.
/// - spotBalance (0x801) takes that asset id as its token and answers in wei of 1e5 per share
///   (a holder of 40 shares reads 4,000,000). USDC (token 0) has 8 decimals.
/// - bbo (0x80e) takes the asset id and answers bid and ask with 8 decimals (0.47 = 47,000,000).
///   An empty side reads 0. A settled outcome reverts, and so does spotBalance for its shares.
/// - 0x814 takes the outcome id and answers (status, 0, question): 1 while trading, 2 just after
///   settlement (outcome 29657, minutes after its 14:00 settlement), 3 for older settled outcomes,
///   0 for an id that doesn't exist; question is 0xffffffff for a standalone outcome.
///   It does not say what the outcome paid, so a market measures that from its own balances.
interface IOutcomeReader {
    /// @return wei_ the account's balance of one outcome side, 1e5 wei per share
    function outcomeShares(address account, uint32 encoding) external view returns (uint256 wei_);

    /// @return wei8 the account's HyperCore spot USDC, 8 decimals
    function spotUsdc(address account) external view returns (uint256 wei8);

    /// @return bid best bid, 8 decimals, 0 when there is none
    /// @return ask best ask, 8 decimals, 0 when there is none
    function outcomeBbo(uint32 encoding) external view returns (uint64 bid, uint64 ask);

    /// @return status 1 trading, 2 or 3 settled, 0 unknown
    /// @return question the question this outcome belongs to, 0xffffffff when standalone
    function outcomeStatus(uint32 outcome) external view returns (uint8 status, uint32 question);

    /// @return HyperCore's L1 block number as HyperEVM sees it now
    function l1Block() external view returns (uint64);
}
