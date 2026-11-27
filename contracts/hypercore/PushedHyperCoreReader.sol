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
/// What trusting the keeper means: the factory reads prices ONLY when a basket is created, to check
/// the $10 minimum seed and that the seed matches the declared weights. Minting and redeeming never
/// read prices, so a wrong or missing snapshot can let a mis-weighted basket be created or block
/// creation, but it can never move, price or trap anyone's tokens.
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

    address public keeper;
    mapping(uint32 => Snapshot) public snapshots;

    event KeeperSet(address keeper);
    event Pushed(uint32 indexed spotIndex, uint64 px, uint64 bid, uint64 ask, uint64 time);

    error NotKeeper();
    error LengthMismatch();
    error BadSnapshot(uint32 spotIndex);
    error NoSnapshot(uint32 spotIndex);
    error NoReference();

    constructor(address owner_, address keeper_) Ownable(owner_) {
        keeper = keeper_;
        emit KeeperSet(keeper_);
    }

    function setKeeper(address keeper_) external onlyOwner {
        keeper = keeper_;
        emit KeeperSet(keeper_);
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

    /// Perp oracle prices aren't pushed: markets on this reader are configured without a reference.
    function oraclePx(uint32) external pure returns (uint64, uint64) {
        revert NoReference();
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
