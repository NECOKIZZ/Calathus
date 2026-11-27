// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IHyperCoreReader} from "../interfaces/IHyperCoreReader.sol";

/// Test HyperCore reader: set prices, books and times by hand; make any read revert.
contract MockHyperCoreReader is IHyperCoreReader {
    struct Spot {
        uint64 px;
        uint64 bid;
        uint64 ask;
        uint64 time;
    }

    mapping(uint32 => Spot) public spots;
    mapping(uint32 => uint64) public oracles;
    mapping(uint32 => uint64) public oracleTimes;
    bool public broken;

    function setSpot(uint32 index, uint64 px, uint64 bid, uint64 ask, uint64 time) external {
        spots[index] = Spot(px, bid, ask, time);
    }

    function setOracle(uint32 asset, uint64 px, uint64 time) external {
        oracles[asset] = px;
        oracleTimes[asset] = time;
    }

    function setBroken(bool b) external {
        broken = b;
    }

    function spotPx(uint32 i) external view returns (uint64, uint64) {
        require(!broken, "precompile down");
        return (spots[i].px, spots[i].time);
    }

    function spotBbo(uint32 i) external view returns (uint64, uint64, uint64) {
        require(!broken, "precompile down");
        return (spots[i].bid, spots[i].ask, spots[i].time);
    }

    function oraclePx(uint32 a) external view returns (uint64, uint64) {
        require(!broken, "precompile down");
        require(oracleTimes[a] != 0, "unknown perp");
        return (oracles[a], oracleTimes[a]);
    }
}
