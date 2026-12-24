// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IHyperCoreReader} from "../interfaces/IHyperCoreReader.sol";

/// @title PushedHyperCoreReader: HyperCore spot prices on Elysium before its precompile is live.
/// @notice A stopgap until Kinetiq's ArbOS upgrade adds the HyperCore market-data precompile. A keeper
/// posts HyperCore spot snapshots (price, best bid, best ask, HyperCore time) read from Hyperliquid's
/// API; the price adapter applies its usual checks (fresh, tight two-sided book). On the upgrade the
/// adapter moves to the precompile reader with one setReader call and this contract is retired.
///
/// What trusting the keeper means: minting and redeeming never read prices. The factory reads them when
/// a basket is created; the fill desk and the rebalancer read them to decide how much a filler or a
/// keeper must deliver, so there a wrong price moves value. That is why a second key, the reference
/// keeper, posts an independent reference price per market (`pushRef`, read as `oraclePx`): the
/// adapter refuses any price more than its maxDeviationBps from the reference. The two keys must
/// differ (the contract refuses the same address for both) and should be held apart; skewing a price
/// then takes both, and even then only within the deviation bound.
///
/// Prices use HyperCore's own units (8 - szDecimals decimals), exactly as the precompile returns them.
contract PushedHyperCoreReader is IHyperCoreReader, Ownable {
    struct Snapshot {
        uint64 px;
        uint64 bid;
        uint64 ask;
        uint64 time; // HyperCore time of the snapshot, unix seconds
    }

    /// A snapshot may be stamped at most this far ahead of the Elysium block (clock skew).
    uint64 public constant MAX_FUTURE_SKEW = 5;

    struct Ref {
        uint64 px;
        uint64 time;
    }

    address public keeper;
    /// A second, separately held key that posts reference prices; never the same address as `keeper`.
    address public refKeeper;
    mapping(uint32 => Snapshot) public snapshots;
    mapping(uint32 => Ref) public refs;

    event KeeperSet(address keeper);
    event RefKeeperSet(address refKeeper);
    event RefPushed(uint32 indexed asset, uint64 px, uint64 time);
    event Pushed(uint32 indexed spotIndex, uint64 px, uint64 bid, uint64 ask, uint64 time);

    error NotKeeper();
    error LengthMismatch();
    error BadSnapshot(uint32 spotIndex);
    error NoSnapshot(uint32 spotIndex);
    error NoReference();
    error SameKey();

    constructor(address owner_, address keeper_) Ownable(owner_) {
        keeper = keeper_;
        emit KeeperSet(keeper_);
    }

    function setKeeper(address keeper_) external onlyOwner {
        if (keeper_ != address(0) && keeper_ == refKeeper) revert SameKey();
        keeper = keeper_;
        emit KeeperSet(keeper_);
    }

    function setRefKeeper(address refKeeper_) external onlyOwner {
        if (refKeeper_ != address(0) && refKeeper_ == keeper) revert SameKey();
        refKeeper = refKeeper_;
        emit RefKeeperSet(refKeeper_);
    }

    /// @notice Post reference prices (by the reference id the adapter's market names as refAsset), all
    /// taken at one time, from a source the price keeper does not use. Older ones are skipped.
    function pushRef(uint32[] calldata assets, uint64[] calldata px, uint64 time) external {
        if (msg.sender != refKeeper) revert NotKeeper();
        uint256 n = assets.length;
        if (px.length != n) revert LengthMismatch();
        if (time == 0 || time > block.timestamp + MAX_FUTURE_SKEW) revert BadSnapshot(0);
        for (uint256 i; i < n; ++i) {
            if (px[i] == 0) revert BadSnapshot(assets[i]);
            if (time <= refs[assets[i]].time) continue;
            refs[assets[i]] = Ref(px[i], time);
            emit RefPushed(assets[i], px[i], time);
        }
    }

    /// @notice Post snapshots, all taken at one HyperCore time. Older-than-stored snapshots are
    /// skipped (not reverted), so two keepers racing can't wedge each other.
    function push(uint32[] calldata idx, uint64[] calldata px, uint64[] calldata bid, uint64[] calldata ask, uint64 time)
        external
    {
        if (msg.sender != keeper) revert NotKeeper();
        uint256 n = idx.length;
        if (px.length != n || bid.length != n || ask.length != n) revert LengthMismatch();
        if (time == 0 || time > block.timestamp + MAX_FUTURE_SKEW) revert BadSnapshot(0);
        for (uint256 i; i < n; ++i) {
            if (px[i] == 0 || bid[i] == 0 || ask[i] < bid[i]) revert BadSnapshot(idx[i]);
            if (time <= snapshots[idx[i]].time) continue;
            snapshots[idx[i]] = Snapshot(px[i], bid[i], ask[i], time);
            emit Pushed(idx[i], px[i], bid[i], ask[i], time);
        }
    }

    function spotPx(uint32 spotIndex) external view returns (uint64, uint64) {
        Snapshot memory s = _get(spotIndex);
        return (s.px, _clamp(s.time));
    }

    function spotBbo(uint32 spotIndex) external view returns (uint64, uint64, uint64) {
        Snapshot memory s = _get(spotIndex);
        return (s.bid, s.ask, _clamp(s.time));
    }

    /// The reference price posted by the reference keeper; reverts when there is none, which the
    /// adapter reads as "no usable price" for a market configured with a reference.
    function oraclePx(uint32 asset) external view returns (uint64, uint64) {
        Ref memory r = refs[asset];
        if (r.time == 0) revert NoReference();
        return (r.px, _clamp(r.time));
    }

    function _get(uint32 spotIndex) private view returns (Snapshot memory s) {
        s = snapshots[spotIndex];
        if (s.time == 0) revert NoSnapshot(spotIndex);
    }

    /// The adapter rejects times after the block; within the allowed skew, report the block's time.
    function _clamp(uint64 t) private view returns (uint64) {
        return t > block.timestamp ? uint64(block.timestamp) : t;
    }
}
