// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IPriceAdapter} from "../interfaces/IPriceAdapter.sol";

contract MockPriceAdapter is IPriceAdapter {
    mapping(address => uint256) public price;
    mapping(address => bool) public bad;

    function set(address token, uint256 usdWad) external {
        price[token] = usdWad;
    }

    function setBad(address token, bool b) external {
        bad[token] = b;
    }

    function priceOf(address token) external view returns (uint256, bool) {
        return (price[token], price[token] > 0 && !bad[token]);
    }
}
