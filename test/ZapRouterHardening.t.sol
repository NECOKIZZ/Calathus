// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ZapRouter} from "../contracts/ZapRouter.sol";
import {MockStock} from "../contracts/mocks/MockStock.sol";
import {ZapFixture} from "./ZapRouter.t.sol";

interface IV3Callback {
    function uniswapV3SwapCallback(int256 amount0Delta, int256 amount1Delta, bytes calldata data) external;
}

/// A pool that calls the router back many times, asking to be paid in a token of its choosing.
contract GreedyCallbackPool {
    address public token0;
    address public token1;
    address public payIn; //   what it asks the router to pay in, through `data`
    uint256 public times; //   how often it calls back per swap
    uint256 public calls;
    address public give; //    a token it sends out, so a single-callback swap can succeed
    uint256 public giveAmount;

    constructor(address t0, address t1, address payIn_, uint256 times_) {
        (token0, token1, payIn, times) = (t0, t1, payIn_, times_);
    }

    function setGive(address t, uint256 a) external {
        (give, giveAmount) = (t, a);
    }

    function swap(address recipient, bool zeroForOne, int256 amountSpecified, uint160, bytes calldata)
        external
        returns (int256 amount0, int256 amount1)
    {
        if (give != address(0)) IERC20(give).transfer(recipient, giveAmount);
        for (uint256 i; i < times; ++i) {
            ++calls;
            if (zeroForOne) IV3Callback(msg.sender).uniswapV3SwapCallback(amountSpecified, 0, abi.encode(payIn));
            else IV3Callback(msg.sender).uniswapV3SwapCallback(0, amountSpecified, abi.encode(payIn));
        }
        return (0, 0);
    }
}

/// Audit 23 Dec, findings 1 and 2: the swap callback pays once, in the swap's own token, and a
/// sale through the router sells everything or nothing.
contract ZapRouterHardeningTest is ZapFixture {
    function test_a_pool_is_paid_once_per_swap() public {
        // $5,000 of other people's dollars sits in the router (queued buys)
        usdg.mint(address(zap), 5_000e6);
        address stock = address(st[0]);
        (address t0, address t1) = address(usdg) < stock ? (address(usdg), stock) : (stock, address(usdg));
        GreedyCallbackPool evil = new GreedyCallbackPool(t0, t1, address(usdg), 10);
        zap.setRoutes(stock, v3(address(evil)));
        uint256 before = usdg.balanceOf(address(zap));
        uint256[] memory s = split();
        vm.prank(kemi);
        vm.expectRevert(ZapRouter.NotPool.selector);
        zap.zapIn(address(v), 100e6, s, all1(), 1, kemi);
        assertEq(usdg.balanceOf(address(zap)), before, "the router's dollars stay put");
        assertEq(usdg.balanceOf(address(evil)), 0);
    }

    function test_a_pool_cannot_choose_the_token_it_is_paid_in() public {
        // the pool calls back once, asking to be paid in another stock the router happens to hold
        MockStock other = st[1];
        other.mint(address(zap), 10e18);
        address stock = address(st[0]);
        (address t0, address t1) = address(usdg) < stock ? (address(usdg), stock) : (stock, address(usdg));
        GreedyCallbackPool evil = new GreedyCallbackPool(t0, t1, address(other), 1);
        st[0].mint(address(evil), 100e18);
        evil.setGive(stock, 1e18); // and delivers plenty of NVDA, so the zap goes through
        zap.setRoutes(stock, v3(address(evil)));
        uint256[] memory s = split();
        vm.prank(kemi);
        zap.zapIn(address(v), 100e6, s, all1(), 1, kemi);
        assertEq(other.balanceOf(address(evil)), 0, "never paid in a token the pool named");
        assertGt(usdg.balanceOf(address(evil)), 0, "paid in the swap's own token");
    }

    function test_a_sale_that_only_partly_fills_reverts_and_strands_nothing() public {
        uint256[] memory s = split();
        vm.prank(kemi);
        uint256 shares = zap.zapIn(address(v), 1_000e6, s, all1(), 1, kemi);
        pools[0].setFillBps(1_000); // the NVDA pool takes only 10% of what it is given
        vm.startPrank(kemi);
        IERC20(address(v)).approve(address(zap), shares);
        vm.expectRevert(); // PartialFill: even with no minimum, nothing is left behind
        zap.zapOut(address(v), shares, all1(), 0, kemi);
        vm.stopPrank();
        for (uint256 i; i < 3; ++i) assertEq(st[i].balanceOf(address(zap)), 0, "no stock stranded in the router");
        assertEq(v.balanceOf(kemi), shares, "the seller still has the shares");
    }

    function test_a_full_sale_still_works() public {
        uint256[] memory s = split();
        vm.prank(kemi);
        uint256 shares = zap.zapIn(address(v), 1_000e6, s, all1(), 1, kemi);
        vm.startPrank(kemi);
        IERC20(address(v)).approve(address(zap), shares);
        uint256 out = zap.zapOut(address(v), shares, all1(), 1, kemi);
        vm.stopPrank();
        assertGt(out, 900e6);
        for (uint256 i; i < 3; ++i) assertEq(st[i].balanceOf(address(zap)), 0);
    }
}
