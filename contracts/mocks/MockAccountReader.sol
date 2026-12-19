// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IHyperCoreAccountReader} from "../interfaces/IHyperCoreAccountReader.sol";

contract MockAccountReader is IHyperCoreAccountReader {
    AccountState public state;
    bool public broken;

    function setState(int256 notional, int256 equity, uint256 mark, uint256 spot, uint64 time) external {
        state = AccountState(notional, equity, mark, spot, time);
    }

    function setBroken(bool b) external {
        broken = b;
    }

    function accountState(address, uint32, uint32) external view returns (AccountState memory) {
        require(!broken, "reader down");
        return state;
    }
}
