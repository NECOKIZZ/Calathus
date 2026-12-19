// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IHyperCoreAccountReader} from "../interfaces/IHyperCoreAccountReader.sol";

contract MockAccountReader is IHyperCoreAccountReader {
    AccountState public state;
    bool public broken;

    /// Convenience setter: position size is derived from notional / mark and core
    /// cash defaults to equity (clamped at zero), matching a simple margin account.
    function setState(int256 notional, int256 equity, uint256 mark, uint256 spot, uint64 time) external {
        int256 size = mark == 0 ? int256(0) : notional * int256(1e30) / int256(mark);
        uint256 coreCash = equity > 0 ? uint256(equity) : 0;
        state = AccountState(notional, size, equity, coreCash, coreCash, mark, spot, time);
    }

    function setFullState(
        int256 notional,
        int256 positionSize,
        int256 equity,
        uint256 coreCash,
        uint256 withdrawable,
        uint256 mark,
        uint256 spot,
        uint64 time
    ) external {
        state = AccountState(notional, positionSize, equity, coreCash, withdrawable, mark, spot, time);
    }

    function setCoreCash(uint256 coreCash) external {
        state.coreCashUsd = coreCash;
        state.withdrawableUsd = coreCash;
    }

    function setWithdrawable(uint256 withdrawable) external {
        state.withdrawableUsd = withdrawable;
    }

    function setBroken(bool b) external {
        broken = b;
    }

    function accountState(address, uint32, uint32) external view returns (AccountState memory) {
        require(!broken, "reader down");
        return state;
    }
}
