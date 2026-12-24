// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IHyperCoreReader} from "../interfaces/IHyperCoreReader.sol";
import {IElysiumAccountReader} from "../interfaces/IElysiumAccountReader.sol";
import {IHyperCoreAccountReader} from "../interfaces/IHyperCoreAccountReader.sol";
import {HyperCoreAccountReader} from "./HyperCoreAccountReader.sol";

/// @title ElysiumL1Reader: IHyperCoreReader + IElysiumAccountReader over Elysium's EL1Read
/// precompiles. This is the one-file swap the stub and config/README.md promised: the price
/// adapter moves to it with one setReader call, and Elysium baskets read inverse-token
/// accounts through the same AccountState shape as HyperEVM.
///
/// Measured on chain 24 Dec 2026 (read-only eth_calls, testnet 99801): the precompiles sit at
/// the same addresses as HyperEVM's L1Read and take the same raw ABI-encoded arguments, no
/// selector. oraclePx(0) and markPx(0) returned moving SOL prices (raw 603,390 -> 604,040 and
/// 600,840 -> 600,600 across samples, perpAssetInfo(0) = SOL, szDecimals 2, so $60.34 at the
/// assumed 6 - szDecimals = 4 decimals), l1BlockNumber advanced, spotPx/spotInfo/bbo answered
/// (spot pair 0 = PURR/USDC), and spotBalance/accountMarginSummary/position2/coreUserExists
/// answered per user. Mainnet 99901 still returns empty (0x) for every one of these calls, so
/// reads there revert PrecompileFailed and isLive() is false: nothing prices off a dead chain.
///
/// ASSUMED, not published: Kinetiq has published no EL1Read address or ABI. The address map,
/// argument encoding and scaling below are HyperEVM L1Read's, verified only by the magnitudes
/// above (SOL ~$60, BTC raw 481,860 at szDecimals 5 = $48,186, APT raw 3,552 at szDecimals 2 =
/// $0.3552). Perp prices are taken as 6 - szDecimals decimals and spot prices as
/// 8 - szDecimals, exactly as IHyperCoreReader documents; the adapter is configured with those
/// decimals per market, so a scaling change at ABI publication is a config change, not a code
/// change, for market reads. Account scaling is HyperCoreAccountReader's (spot total / 100,
/// accountValue passthrough, szi * markRaw notional). Re-verify every field against the
/// published ABI and a reconciled real account before trusting NAV from this reader.
///
/// Builder-deployed (HIP-3) perps are NOT served yet: oraclePx/markPx/perpAssetInfo/
/// position2 at read index 10002 (xyz:NVDA on mainnet) revert with empty data on 99801, and
/// perpAssetInfo reverts EL1ReadUnavailable(2). That failure is explicit here, never silent:
/// oraclePx/markPx revert BuilderDexNotServed for any index >= 10000, and the constructor
/// refuses an account reader configured for a builder dex. So stock-perp reference checks
/// (xyz:NVDA etc.) stay off and inverse-token accounts on builder dexes cannot be read from
/// Elysium until Kinetiq serves them; a main-dex account can. When builder reads flip live,
/// the guard is the one place to relax, after re-measuring.
///
/// A spot pair that does not exist in this environment can return a placeholder price
/// (spotPx(702) returned exactly 1,000,000 with a zero bid on 99801). Never trust spotPx
/// alone: HyperCorePriceAdapter already requires a tight two-sided book, and the zero bid
/// fails it. Keep that check.
///
/// coreTime is HyperCore's own time for the snapshot the block reads (Kinetiq's clock at 0xE15,
/// status().coreTimeMs, published with the precompiles' live alpha on 24 Dec 2026), never later
/// than the Elysium block. While the clock reports DOWN or HALTED, coreTime is 0, so the price
/// adapter treats every price as stale: nothing prices off a stalled snapshot.
contract ElysiumL1Reader is IHyperCoreReader, IElysiumAccountReader {
    // EL1Read precompiles, same addresses as HyperEVM L1Read (measured, see above).
    address internal constant MARK_PX = 0x0000000000000000000000000000000000000806;
    address internal constant ORACLE_PX = 0x0000000000000000000000000000000000000807;
    address internal constant SPOT_PX = 0x0000000000000000000000000000000000000808;
    address internal constant L1_BLOCK_NUMBER = 0x0000000000000000000000000000000000000809;
    address internal constant BBO = 0x000000000000000000000000000000000000080e;
    /// Elysium's clock and pin oracle: status() gives the pinned HyperCore snapshot's time.
    address internal constant CLOCK = 0x0000000000000000000000000000000000000E15;
    uint8 internal constant CLOCK_LAGGING = 1; // statuses above this (DOWN, HALTED) count as stale
    uint32 internal constant SPOT_ASSET_OFFSET = 10_000; // a spot pair's asset id is 10000 + its index
    /// Main-dex perp read indices are < 10000; builder dex d starts at d * 10000.
    uint32 internal constant BUILDER_INDEX_FLOOR = 10_000;

    uint256 public immutable elysiumChainId; // 99801 testnet or 99901 mainnet
    /// Account reads delegate to a market-bound HyperCoreAccountReader (same precompile
    /// addresses and scaling). Zero for a market-only deployment (price adapter); account
    /// reads then revert AccountReaderNotConfigured instead of returning invented state.
    HyperCoreAccountReader public immutable accountReader;

    error BadChainId(uint256 chainId);
    error WrongChain(uint256 expected, uint256 actual);
    error BuilderDexNotServed(uint32 perpIndex, uint32 perpDexIndex);
    error AccountReaderNotConfigured();
    error PrecompileFailed(address precompile);

    constructor(uint256 elysiumChainId_, HyperCoreAccountReader accountReader_) {
        if (elysiumChainId_ != 99_801 && elysiumChainId_ != 99_901) revert BadChainId(elysiumChainId_);
        // The same addresses answer on HyperEVM with mainnet data, so a reader deployed on
        // the wrong chain would look live while pricing a different environment. Refuse.
        if (block.chainid != elysiumChainId_) revert WrongChain(elysiumChainId_, block.chainid);
        if (address(accountReader_) != address(0) && accountReader_.perpDexIndex() != 0) {
            revert BuilderDexNotServed(accountReader_.perpReadIndex(), accountReader_.perpDexIndex());
        }
        elysiumChainId = elysiumChainId_;
        accountReader = accountReader_;
    }

    /// @notice True only when a market read actually answers. l1BlockNumber alone answered
    /// for days while market data reverted EL1ReadUnavailable, so it proves nothing; probe
    /// oraclePx(0) (a main-dex market in every environment measured) and require a price.
    function isLive() external view returns (bool) {
        if (!_clock()) return false;
        (bool ok, bytes memory out) = ORACLE_PX.staticcall(abi.encode(uint32(0)));
        if (!ok || out.length != 32) return false;
        return abi.decode(out, (uint64)) != 0;
    }

    /// HyperCore's time for the pinned snapshot, in seconds, capped at the block's own time; 0 while
    /// the clock reports DOWN or HALTED. Reverts if the clock doesn't answer.
    function coreTimeNow() public view returns (uint64) {
        (bool ok, bytes memory out) = CLOCK.staticcall(abi.encodeWithSignature("status()"));
        if (!ok || out.length < 256) revert PrecompileFailed(CLOCK);
        (uint8 st,,,, uint64 coreTimeMs,,,) =
            abi.decode(out, (uint8, uint8, uint64, uint64, uint64, uint64, uint64, uint64));
        if (st > CLOCK_LAGGING) return 0;
        uint64 t = coreTimeMs / 1000;
        return t > block.timestamp ? uint64(block.timestamp) : t;
    }

    /// LIVE (status 0) and answering.
    function _clock() private view returns (bool live) {
        (bool ok, bytes memory out) = CLOCK.staticcall(abi.encodeWithSignature("status()"));
        if (!ok || out.length < 256) return false;
        return abi.decode(out, (uint8)) == 0;
    }

    function l1BlockNumber() external view returns (uint64) {
        return abi.decode(_read(L1_BLOCK_NUMBER, ""), (uint64));
    }

    // ------------------------------------------------------------------ market reads

    function spotPx(uint32 spotIndex) external view returns (uint64 px, uint64 coreTime) {
        px = abi.decode(_read(SPOT_PX, abi.encode(spotIndex)), (uint64));
        coreTime = coreTimeNow();
    }

    function spotBbo(uint32 spotIndex) external view returns (uint64 bid, uint64 ask, uint64 coreTime) {
        (bid, ask) = abi.decode(_read(BBO, abi.encode(SPOT_ASSET_OFFSET + spotIndex)), (uint64, uint64));
        coreTime = coreTimeNow();
    }

    /// @notice Oracle price by main-dex read index. Builder indices revert
    /// BuilderDexNotServed (measured unserved on 99801), so an adapter configured with a
    /// stock-perp reference fails its price check loudly in logs instead of reading a
    /// placeholder. The adapter catches the revert and reports no usable price.
    function oraclePx(uint32 perpAsset) external view returns (uint64 px, uint64 coreTime) {
        if (perpAsset >= BUILDER_INDEX_FLOOR) revert BuilderDexNotServed(perpAsset, perpAsset / 10_000);
        px = abi.decode(_read(ORACLE_PX, abi.encode(perpAsset)), (uint64));
        coreTime = coreTimeNow();
    }

    function markPx(uint32 perpIndex) external view returns (uint64 px, uint64 coreTime) {
        if (perpIndex >= BUILDER_INDEX_FLOOR) revert BuilderDexNotServed(perpIndex, perpIndex / 10_000);
        px = abi.decode(_read(MARK_PX, abi.encode(perpIndex)), (uint64));
        coreTime = coreTimeNow();
    }

    // ------------------------------------------------------------------ account reads

    function accountState(address user, uint32 perpReadIndex, uint32 perpDexIndex)
        external
        view
        returns (IHyperCoreAccountReader.AccountState memory)
    {
        if (perpDexIndex != 0 || perpReadIndex >= BUILDER_INDEX_FLOOR) {
            revert BuilderDexNotServed(perpReadIndex, perpDexIndex);
        }
        if (address(accountReader) == address(0)) revert AccountReaderNotConfigured();
        IHyperCoreAccountReader.AccountState memory s = accountReader.accountState(user, perpReadIndex, perpDexIndex);
        s.coreTime = coreTimeNow(); // the snapshot's own time, not the block's
        return s;
    }

    function coreUserExists(address user) external view returns (bool) {
        if (address(accountReader) == address(0)) revert AccountReaderNotConfigured();
        return accountReader.coreUserExists(user);
    }

    /// @notice Assert the configured account market is the expected coin on this chain.
    /// Deploy flow calls it once, as on HyperEVM. Builder configs never reach here: the
    /// constructor already refused them.
    function verifyMarket() external view returns (bool) {
        if (address(accountReader) == address(0)) revert AccountReaderNotConfigured();
        return accountReader.verifyMarket();
    }

    function _read(address precompile, bytes memory input) private view returns (bytes memory out) {
        bool ok;
        (ok, out) = precompile.staticcall(input);
        if (!ok || out.length == 0) revert PrecompileFailed(precompile);
    }
}
