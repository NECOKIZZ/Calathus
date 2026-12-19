// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

interface IV3SwapCallback {
    function uniswapV3SwapCallback(int256 amount0Delta, int256 amount1Delta, bytes calldata data) external;
}

/// Test pool with the Uniswap v3 swap interface and a fixed price: 1 token0 = `px1e18 / 1e18` token1
/// (raw units), minus `feeBps`. Pays out first, then calls back and checks it was paid, like the real one.
/// `greedy` makes it ask for more than the swap's input, to test the router refuses.
contract MockV3Pool {
    address public immutable token0;
    address public immutable token1;
    uint256 public px1e18; // token1 raw units per token0 raw unit, × 1e18
    uint16 public feeBps;
    bool public greedy;
    uint16 public fillBps = 10_000; // partial fill: take only this share of the input

    constructor(address t0, address t1, uint256 px, uint16 fee) {
        token0 = t0;
        token1 = t1;
        px1e18 = px;
        feeBps = fee;
    }

    function setPrice(uint256 px) external {
        px1e18 = px;
    }

    function setGreedy(bool g) external {
        greedy = g;
    }

    function setFillBps(uint16 bps) external {
        fillBps = bps;
    }

    function swap(address recipient, bool zeroForOne, int256 amountSpecified, uint160, bytes calldata data)
        external
        returns (int256 amount0, int256 amount1)
    {
        require(amountSpecified > 0, "exact input only");
        uint256 inAmt = uint256(amountSpecified) * fillBps / 10_000; // partial fill leaves the rest with the caller
        uint256 net = inAmt * (10_000 - feeBps) / 10_000;
        uint256 out = zeroForOne ? net * px1e18 / 1e18 : net * 1e18 / px1e18;
        (IERC20 tin, IERC20 tout) = zeroForOne ? (IERC20(token0), IERC20(token1)) : (IERC20(token1), IERC20(token0));
        tout.transfer(recipient, out);
        uint256 ask = greedy ? inAmt * 2 : inAmt;
        uint256 before = tin.balanceOf(address(this));
        if (zeroForOne) {
            (amount0, amount1) = (int256(ask), -int256(out));
        } else {
            (amount0, amount1) = (-int256(out), int256(ask));
        }
        IV3SwapCallback(msg.sender).uniswapV3SwapCallback(amount0, amount1, data);
        require(tin.balanceOf(address(this)) - before >= ask, "not paid");
    }
}
