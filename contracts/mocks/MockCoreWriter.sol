// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ICoreWriterAdapter} from "../interfaces/ICoreWriterAdapter.sol";

contract MockCoreWriter is ICoreWriterAdapter {
    int256 public netDelta;
    uint256 public calls;
    bool public broken;

    function setBroken(bool b) external {
        broken = b;
    }

    function increaseShort(uint256 usd) external {
        require(!broken, "writer down");
        netDelta += int256(usd);
        calls++;
    }

    function decreaseShort(uint256 usd) external {
        require(!broken, "writer down");
        netDelta -= int256(usd);
        calls++;
    }

    function adjustShort(int256 delta) external {
        require(!broken, "writer down");
        netDelta += delta;
        calls++;
    }
}
