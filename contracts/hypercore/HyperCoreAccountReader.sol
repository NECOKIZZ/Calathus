// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IHyperCoreAccountReader} from "../interfaces/IHyperCoreAccountReader.sol";

/// @title HyperCoreAccountReader: production IHyperCoreAccountReader over HyperEVM's L1Read
/// precompiles. One reader per inverse token, bound to one market by immutable config.
///
/// The index trap (measured on mainnet 19 Dec 2026, probe-results.md): position2, markPx and
/// perpAssetInfo take the READ INDEX (dexIndex * 10000 + indexInMeta; xyz:NVDA = 10002), not
/// the order ASSET ID (100000 + dexIndex * 10000 + indexInMeta = 110002, which reverts).
/// Both numbers are stored separately here, and accountState reverts BadMarketConfig unless
/// the caller passes the read index, so wiring an asset id into InverseToken.perpAsset fails
/// loudly at the first read instead of silently pricing nothing. verifyMarket() additionally
/// asserts on chain that the read index really is the expected coin and, when a spot pair is
/// configured, that spotInfo names USDC as its quote token and tokenInfo names the expected
/// base token with the configured size decimals; the deploy flow calls it. The asset id and
/// dex index are cross-checked arithmetically in the constructor instead. On the main dex
/// (dex 0) the order asset id is the read index itself; on a builder dex it is
/// 100000 + readIndex.
///
/// Reads follow Bounce's HyperliquidHandler (github.com/bounce-tech/bounce-smart-contracts,
/// MIT): spotBalance for spot USDC, accountMarginSummary for perp equity. Keep the token in
/// standard (disabled) abstraction mode: unified accounts reshape both reads.
contract HyperCoreAccountReader is IHyperCoreAccountReader {
    // L1Read precompiles. Raw ABI-encoded arguments, no function selector.
    address internal constant SPOT_BALANCE = 0x0000000000000000000000000000000000000801;
    address internal constant MARK_PX = 0x0000000000000000000000000000000000000806;
    address internal constant SPOT_PX = 0x0000000000000000000000000000000000000808;
    address internal constant L1_BLOCK_NUMBER = 0x0000000000000000000000000000000000000809;
    address internal constant PERP_ASSET_INFO = 0x000000000000000000000000000000000000080a;
    address internal constant SPOT_INFO = 0x000000000000000000000000000000000000080b;
    address internal constant TOKEN_INFO = 0x000000000000000000000000000000000000080C;
    address internal constant ACCOUNT_MARGIN_SUMMARY = 0x000000000000000000000000000000000000080F;
    address internal constant CORE_USER_EXISTS = 0x0000000000000000000000000000000000000810;
    address internal constant POSITION2 = 0x0000000000000000000000000000000000000813;

    uint64 internal constant USDC_TOKEN = 0; // HyperCore spot token 0 is USDC (8 decimals)
    uint32 public constant SPOT_UNCONFIGURED = type(uint32).max;

    uint32 public immutable perpReadIndex; // e.g. 10002 for xyz:NVDA; what the precompiles take
    uint32 public immutable perpAssetId; // e.g. 110002; for orders/bbo only, never passed to reads
    uint32 public immutable perpDexIndex; // e.g. 1 for xyz
    uint8 public immutable perpSzDecimals; // e.g. 3 for xyz:NVDA
    uint32 public immutable spotPairIndex; // e.g. 702 for NVDAX/USDC; SPOT_UNCONFIGURED = none
    uint8 public immutable spotSzDecimals; // base token szDecimals, e.g. 2 for NVDAX
    bytes32 public immutable expectedCoinHash;
    string public expectedCoin; // e.g. "xyz:NVDA"; strings cannot be immutable
    bytes32 public immutable expectedSpotBaseHash;
    string public expectedSpotBase; // e.g. "NVDAX"; empty when no spot pair is configured

    error BadConfig();
    error BadMarketConfig(uint32 perpAsset, uint32 perpDexIndex);
    error PrecompileFailed(address precompile);
    error MarketMismatch();

    constructor(
        uint32 perpReadIndex_,
        uint32 perpAssetId_,
        uint32 perpDexIndex_,
        uint8 perpSzDecimals_,
        uint32 spotPairIndex_,
        uint8 spotSzDecimals_,
        string memory expectedCoin_,
        string memory expectedSpotBase_
    ) {
        // Perp prices carry 6 - szDecimals decimals and spot prices 8 - szDecimals, so both
        // bounds keep the scaling exponents below non-negative.
        if (perpSzDecimals_ > 6 || spotSzDecimals_ > 8 || bytes(expectedCoin_).length == 0) {
            revert BadConfig();
        }
        // A configured spot pair must name its base token for verifyMarket to check, and an
        // unconfigured pair must not carry a name nothing will check.
        if ((spotPairIndex_ == SPOT_UNCONFIGURED) != (bytes(expectedSpotBase_).length == 0)) {
            revert BadConfig();
        }
        // Index arithmetic (measured, probe-results.md): readIndex = dex * 10000 + indexInMeta.
        // The order asset id is the read index on the main dex (dex 0) and 100000 + readIndex
        // on a builder dex. A config that breaks it is wiring the trap in by hand.
        if (perpReadIndex_ < perpDexIndex_ * 10_000 || perpReadIndex_ >= (perpDexIndex_ + 1) * 10_000) {
            revert BadConfig();
        }
        uint32 expectedAssetId = perpDexIndex_ == 0 ? perpReadIndex_ : 100_000 + perpReadIndex_;
        if (perpAssetId_ != expectedAssetId) revert BadConfig();
        perpReadIndex = perpReadIndex_;
        perpAssetId = perpAssetId_;
        perpDexIndex = perpDexIndex_;
        perpSzDecimals = perpSzDecimals_;
        spotPairIndex = spotPairIndex_;
        spotSzDecimals = spotSzDecimals_;
        expectedCoin = expectedCoin_;
        expectedCoinHash = keccak256(bytes(expectedCoin_));
        expectedSpotBase = expectedSpotBase_;
        expectedSpotBaseHash = keccak256(bytes(expectedSpotBase_));
    }

    /// @notice Assert the configured read index is the expected market on chain. Deploy flow
    /// calls this once; a wrong index (asset id, wrong dex, stale meta) reverts MarketMismatch.
    struct PerpAssetInfo {
        string coin;
        uint32 marginTableId;
        uint8 szDecimals;
        uint8 maxLeverage;
        bool onlyIsolated;
    }

    /// Spot pair metadata (hyper-evm-lib PrecompileLib.SpotInfo, MIT): tokens is
    /// [base, quote] HyperCore token indices.
    struct SpotInfo {
        string name;
        uint64[2] tokens;
    }

    /// Spot token metadata (hyper-evm-lib PrecompileLib.TokenInfo, MIT).
    struct TokenInfo {
        string name;
        uint64[] spots;
        uint64 deployerTradingFeeShare;
        address deployer;
        address evmContract;
        uint8 szDecimals;
        uint8 weiDecimals;
        int8 evmExtraWeiDecimals;
    }

    function verifyMarket() external view returns (bool) {
        // The precompile returns one dynamic struct, so the encoding carries a leading
        // offset word (measured on mainnet); decode as a struct, not as loose fields.
        PerpAssetInfo memory info =
            abi.decode(_read(PERP_ASSET_INFO, abi.encode(perpReadIndex)), (PerpAssetInfo));
        if (keccak256(bytes(info.coin)) != expectedCoinHash || info.szDecimals != perpSzDecimals) {
            revert MarketMismatch();
        }
        if (spotPairIndex != SPOT_UNCONFIGURED) {
            SpotInfo memory spot =
                abi.decode(_read(SPOT_INFO, abi.encode(uint64(spotPairIndex))), (SpotInfo));
            // The tracking spot price is only meaningful against USDC (token 0).
            if (spot.tokens[1] != USDC_TOKEN) revert MarketMismatch();
            TokenInfo memory base =
                abi.decode(_read(TOKEN_INFO, abi.encode(spot.tokens[0])), (TokenInfo));
            if (
                keccak256(bytes(base.name)) != expectedSpotBaseHash
                    || base.szDecimals != spotSzDecimals
            ) {
                revert MarketMismatch();
            }
        }
        return true;
    }

    function accountState(address user, uint32 perpAsset, uint32 perpDexIndex_)
        external
        view
        returns (AccountState memory s)
    {
        if (perpAsset != perpReadIndex || perpDexIndex_ != perpDexIndex) {
            revert BadMarketConfig(perpAsset, perpDexIndex_);
        }

        // Spot USDC: total is 8-decimal wei; floor to 6 decimals like Bounce's handler
        // (it also uses total, not total - hold).
        (uint64 spotTotal,,) =
            abi.decode(_read(SPOT_BALANCE, abi.encode(user, USDC_TOKEN)), (uint64, uint64, uint64));
        s.spotUsdcUsd = uint256(spotTotal) / 100;

        // Perp equity: accountValue is already 6-decimal USD and already nets unrealised PnL
        // and settled funding (funding settles hourly into the balance). Never subtract a
        // funding-owed term on top of it; that double-counts.
        (int64 accountValue,,,) = abi.decode(
            _read(ACCOUNT_MARGIN_SUMMARY, abi.encode(perpDexIndex, user)),
            (int64, uint64, uint64, int64)
        );
        s.perpAccountValueUsd = int256(accountValue);

        (int64 szi,,,,) = abi.decode(
            _read(POSITION2, abi.encode(user, perpReadIndex)),
            (int64, uint64, int64, uint32, bool)
        );
        uint64 markRaw = abi.decode(_read(MARK_PX, abi.encode(perpReadIndex)), (uint64));
        // szi is scaled by 10^perpSzDecimals and markRaw by 10^(6-perpSzDecimals), so their
        // product is USD scaled by 10^6 exactly: no division, no rounding.
        s.signedNotionalUsd = int256(szi) * int256(uint256(markRaw));
        // markRaw decimals are 6 - perpSzDecimals; lift to 1e18.
        s.markPx = uint256(markRaw) * 10 ** (12 + uint256(perpSzDecimals));

        if (spotPairIndex != SPOT_UNCONFIGURED) {
            uint64 spotRaw = abi.decode(_read(SPOT_PX, abi.encode(spotPairIndex)), (uint64));
            // spotRaw decimals are 8 - spotSzDecimals; lift to 1e18. Unconfigured stays 0,
            // which the tracking spot check treats as "skip".
            s.spotPx = uint256(spotRaw) * 10 ** (10 + uint256(spotSzDecimals));
        }

        s.l1Block = abi.decode(_read(L1_BLOCK_NUMBER, ""), (uint64));
        // HyperEVM serves HyperCore state as of the current block's construction, so the
        // reading is stamped with block.timestamp (same convention as HyperEvmL1Reader).
        s.coreTime = uint64(block.timestamp);
    }

    function coreUserExists(address user) external view returns (bool) {
        return abi.decode(_read(CORE_USER_EXISTS, abi.encode(user)), (bool));
    }

    function _read(address precompile, bytes memory input) private view returns (bytes memory out) {
        bool ok;
        (ok, out) = precompile.staticcall(input);
        if (!ok || out.length == 0) revert PrecompileFailed(precompile);
    }
}
