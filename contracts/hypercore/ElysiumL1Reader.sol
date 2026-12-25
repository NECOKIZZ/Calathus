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
/// Official spec (elysium.kinetiq.xyz/docs/el1read, updated 24 Dec 2026): HyperEVM L1Read
/// calls live at the same addresses 0x800-0x814 on Elysium, raw abi.encode arguments with
/// no selector; Elysium extensions sit at 0x8ef-0x8ff and the status/pin clock at 0xE15
/// (both selector-based). Perp prices scale at 10^(6 - szDecimals), spot at
/// 10^(8 - base szDecimals). A HIP-3 (builder-dex) perp's market/read index is
/// dex * 10000 + index; its unified asset id (orders, bbo) is 100000 + that. The two
/// numbering spaces must not be confused: oraclePx/markPx/perpAssetInfo/position2 take
/// the read index, bbo takes the asset id.
///
/// Measured read-only 25 Dec 2026, testnet 99801: builder reads serve. Index 10000 is
/// test:ABC (szDecimals 0), oraclePx raw 1,000,000, markPx raw 1,005,128, bbo(110000)
/// bid 1,000,000 / ask 0; position2 and accountMarginSummary for dex 1 answer. Indices
/// 10001 and 10002 do not exist in this environment and revert (perpAssetInfo with
/// EL1ReadUnavailable(2), prices/position2 with empty revert data), as does bbo(110002).
/// So there is no builder guard here any more: a served builder market reads like any
/// other, and a nonexistent one fails closed as PrecompileFailed. 10002 reverting on
/// testnet says nothing about xyz:NVDA on mainnet; it is simply not a testnet market.
/// Mainnet 99901 still returns empty (0x) for every read including 0xE15, so reads
/// there revert PrecompileFailed and isLive() is false: nothing prices off a dead chain.
/// Account scaling is HyperCoreAccountReader's (spot total / 100, accountValue
/// passthrough, szi * markRaw notional); reconcile a real account against the info API
/// before trusting NAV from this reader.
///
/// A spot pair that does not exist in this environment can return a placeholder price
/// (spotPx(702) returned exactly 1,000,000 with a zero bid on 99801). Never trust spotPx
/// alone: HyperCorePriceAdapter already requires a tight two-sided book, and the zero bid
/// fails it. Keep that check. Perp prices get the same treatment here: a zero oracle or
/// mark reverts instead of pricing at nothing.
///
/// Freshness is the pin's, checked with the clock's own guard: coreTimeNow calls
/// requireLive(MAX_CORE_AGE_MS) at 0xE15 and returns the pinned HyperCore time in
/// seconds, capped at the block's own time. If the pin is older than the bound, or the
/// clock reports an outage (LAGGING past the bound, DOWN, HALTED), coreTime is 0, so
/// consumers treat every price as stale. If the clock does not answer at all (mainnet
/// today), reads revert PrecompileFailed. Note the docs' caveat: in a near-head eth_call
/// the data answer can come from a different height than the pin requireLive checked;
/// inside a transaction both describe the block's pin.
contract ElysiumL1Reader is IHyperCoreReader, IElysiumAccountReader {
    // EL1Read precompiles, same addresses as HyperEVM L1Read (official spec, see above).
    address internal constant MARK_PX = 0x0000000000000000000000000000000000000806;
    address internal constant ORACLE_PX = 0x0000000000000000000000000000000000000807;
    address internal constant SPOT_PX = 0x0000000000000000000000000000000000000808;
    address internal constant L1_BLOCK_NUMBER = 0x0000000000000000000000000000000000000809;
    address internal constant BBO = 0x000000000000000000000000000000000000080e;
    /// Elysium's status/pin clock: requireLive/status/coreBlock, selector-based.
    address internal constant CLOCK = 0x0000000000000000000000000000000000000E15;
    uint32 internal constant SPOT_ASSET_OFFSET = 10_000; // a spot pair's asset id is 10000 + its index
    /// Oldest pin, in ms, that still counts as live. The docs' example bound and the
    /// network's own LAGGING threshold; a pin older than this prices nothing here,
    /// however loose a consumer's own maxAge is.
    uint64 public constant MAX_CORE_AGE_MS = 2_000;

    uint256 public immutable elysiumChainId; // 99801 testnet or 99901 mainnet
    /// Account reads delegate to a market-bound HyperCoreAccountReader (same precompile
    /// addresses and scaling, builder-dex markets included: its constructor already
    /// cross-checks read index, asset id and dex index, and verifyMarket asserts the
    /// coin name on chain). Zero for a market-only deployment (price adapter); account
    /// reads then revert AccountReaderNotConfigured instead of returning invented state.
    HyperCoreAccountReader public immutable accountReader;

    error BadChainId(uint256 chainId);
    error WrongChain(uint256 expected, uint256 actual);
    error AccountReaderNotConfigured();
    error PrecompileFailed(address precompile);

    constructor(uint256 elysiumChainId_, HyperCoreAccountReader accountReader_) {
        if (elysiumChainId_ != 99_801 && elysiumChainId_ != 99_901) revert BadChainId(elysiumChainId_);
        // The same addresses answer on HyperEVM with mainnet data, so a reader deployed on
        // the wrong chain would look live while pricing a different environment. Refuse.
        if (block.chainid != elysiumChainId_) revert WrongChain(elysiumChainId_, block.chainid);
        elysiumChainId = elysiumChainId_;
        accountReader = accountReader_;
    }

    /// @notice True only when the pin is live and a market read actually answers.
    /// l1BlockNumber alone answered for days while market data reverted
    /// EL1ReadUnavailable, so it proves nothing; probe oraclePx(0) (a main-dex market
    /// in every environment measured) and require a price.
    function isLive() external view returns (bool) {
        (bool live,) = _requireLive(MAX_CORE_AGE_MS, false);
        if (!live) return false;
        (bool ok, bytes memory out) = ORACLE_PX.staticcall(abi.encode(uint32(0)));
        if (!ok || out.length != 32) return false;
        return abi.decode(out, (uint64)) != 0;
    }

    /// @notice The clock's freshness guard, exposed for deploy and monitoring code.
    /// Returns the pinned HyperCore height and time; reverts with the clock's own
    /// NotLive(status, coreAgeMs) when the pin is missing, outaged or too old, and
    /// PrecompileFailed when the clock does not answer at all.
    function requireLive(uint64 maxCoreAgeMs) external view returns (uint64 coreHeight, uint64 coreTimeMs) {
        (bool ok, bytes memory out) =
            CLOCK.staticcall(abi.encodeWithSignature("requireLive(uint64)", maxCoreAgeMs));
        if (ok && out.length == 64) return abi.decode(out, (uint64, uint64));
        if (!ok && out.length != 0) {
            // Bubble NotLive verbatim: the status and age are the useful part.
            assembly {
                revert(add(out, 32), mload(out))
            }
        }
        revert PrecompileFailed(CLOCK);
    }

    /// HyperCore's time for the pinned snapshot, in seconds, capped at the block's own
    /// time; 0 while the pin is not live within MAX_CORE_AGE_MS. Reverts if the clock
    /// doesn't answer.
    function coreTimeNow() public view returns (uint64) {
        (bool live, uint64 coreTimeMs) = _requireLive(MAX_CORE_AGE_MS, true);
        if (!live) return 0;
        uint64 t = coreTimeMs / 1000;
        return t > block.timestamp ? uint64(block.timestamp) : t;
    }

    /// requireLive as a predicate. A clock that answers with a revert (NotLive) is
    /// "not live". A clock that does not answer at all (empty return, mainnet today)
    /// reverts PrecompileFailed when strict, so a dead chain never reads as merely
    /// stale; isLive passes strict=false and reports false instead.
    function _requireLive(uint64 maxCoreAgeMs, bool strict) private view returns (bool live, uint64 coreTimeMs) {
        (bool ok, bytes memory out) =
            CLOCK.staticcall(abi.encodeWithSignature("requireLive(uint64)", maxCoreAgeMs));
        if (ok && out.length == 64) {
            (, coreTimeMs) = abi.decode(out, (uint64, uint64));
            return (true, coreTimeMs);
        }
        // Only the clock's own NotLive is "not live"; any other revert is a broken
        // clock and must not masquerade as a stale pin.
        if (!ok && out.length >= 4 && bytes4(out) == bytes4(keccak256("NotLive(uint8,uint64)"))) {
            return (false, 0);
        }
        if (!strict) return (false, 0);
        revert PrecompileFailed(CLOCK);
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

    /// @notice Oracle price by perp read index: main dex below 10000, builder dex d at
    /// d * 10000 + index (xyz:NVDA is 10002 on mainnet, test:ABC is 10000 on testnet).
    /// Not the unified asset id (110002): that names dex 11 index 2 here and reverts
    /// while no such market exists. A nonexistent index reverts PrecompileFailed; the
    /// adapter catches it and reports no usable price.
    function oraclePx(uint32 perpIndex) external view returns (uint64 px, uint64 coreTime) {
        px = _readPrice(ORACLE_PX, perpIndex);
        coreTime = coreTimeNow();
    }

    /// @notice Mark price by perp read index, same numbering as oraclePx.
    function markPx(uint32 perpIndex) external view returns (uint64 px, uint64 coreTime) {
        px = _readPrice(MARK_PX, perpIndex);
        coreTime = coreTimeNow();
    }

    // ------------------------------------------------------------------ account reads

    /// @notice Account state for the bound market, builder dexes included. The delegate
    /// reverts BadMarketConfig unless (perpReadIndex, perpDexIndex) is exactly its
    /// configured market, so an asset id or wrong dex fails loudly, never silently.
    function accountState(address user, uint32 perpReadIndex, uint32 perpDexIndex)
        external
        view
        returns (IHyperCoreAccountReader.AccountState memory)
    {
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
    /// Deploy flow calls it once, as on HyperEVM. This is what keeps a builder config
    /// honest: index 10000 is test:ABC on testnet and something else elsewhere, and
    /// only the coin name tells them apart.
    function verifyMarket() external view returns (bool) {
        if (address(accountReader) == address(0)) revert AccountReaderNotConfigured();
        return accountReader.verifyMarket();
    }

    function _readPrice(address precompile, uint32 perpIndex) private view returns (uint64 px) {
        px = abi.decode(_read(precompile, abi.encode(perpIndex)), (uint64));
        if (px == 0) revert PrecompileFailed(precompile); // a placeholder, not a price
    }

    function _read(address precompile, bytes memory input) private view returns (bytes memory out) {
        bool ok;
        (ok, out) = precompile.staticcall(input);
        if (!ok || out.length == 0) revert PrecompileFailed(precompile);
    }
}
