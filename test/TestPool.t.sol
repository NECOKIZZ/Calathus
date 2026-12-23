// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {BasketFactory} from "../contracts/BasketFactory.sol";
import {BasketVault} from "../contracts/BasketVault.sol";
import {ZapRouter, IPoolManager} from "../contracts/ZapRouter.sol";
import {MockStock} from "../contracts/mocks/MockStock.sol";
import {MockPriceAdapter} from "../contracts/mocks/MockPriceAdapter.sol";
import {PushedHyperCoreReader} from "../contracts/hypercore/PushedHyperCoreReader.sol";
import {TestStock} from "../contracts/testnet/TestStock.sol";
import {TestPool, ISpotPxReader} from "../contracts/testnet/TestPool.sol";

/// Testnet stand-ins: a TestStock bought and sold through its TestPool at the keeper's pushed price.
contract TestPoolTest is Test {
    MockStock usdc;
    PushedHyperCoreReader reader;
    TestStock[3] st;
    TestPool[3] pools;
    uint32[3] idx = [uint32(650001), 650002, 650010];
    uint64[3] px = [uint64(400e6), 200e6, 500e6]; // $400, $200, $500, 6 decimals
    BasketFactory factory;
    ZapRouter zap;
    MockPriceAdapter prices;
    address kemi = makeAddr("kemi");
    address treasury = makeAddr("treasury");

    function setUp() public {
        vm.warp(1_766_000_000);
        usdc = new MockStock("USD Coin", "USDC", 6);
        reader = new PushedHyperCoreReader(address(this), address(this));
        _push();
        prices = new MockPriceAdapter();
        factory = new BasketFactory(address(this), prices);
        factory.setHypePriceUsd18(40e18);
        zap = new ZapRouter(address(this), usdc, address(factory), IPoolManager(address(0)), treasury);
        factory.setZapper(address(zap), true);
        string[3] memory n = ["TSLA", "NVDA", "MSFT"];
        for (uint256 i; i < 3; ++i) {
            st[i] = new TestStock(n[i], n[i], address(this));
            pools[i] = new TestPool(address(this), usdc, st[i], ISpotPxReader(address(reader)), idx[i], 6, 30, 300);
            st[i].setMinter(address(pools[i]), true);
            prices.set(address(st[i]), uint256(px[i]) * 1e12);
            factory.setToken(address(st[i]), BasketFactory.Kind.STOCK, true);
            ZapRouter.Route[] memory r = new ZapRouter.Route[](1);
            r[0].pool = address(pools[i]);
            zap.setRoutes(address(st[i]), r);
        }
        usdc.mint(kemi, 10_000e6);
        vm.prank(kemi);
        usdc.approve(address(zap), type(uint256).max);
    }

    function _push() internal {
        uint32[] memory i = new uint32[](3);
        uint64[] memory p = new uint64[](3);
        uint64[] memory b = new uint64[](3);
        uint64[] memory a = new uint64[](3);
        for (uint256 k; k < 3; ++k) (i[k], p[k], b[k], a[k]) = (idx[k], px[k], px[k] - px[k] / 2000, px[k] + px[k] / 2000);
        reader.push(i, p, b, a, uint64(block.timestamp));
    }

    function test_quote_uses_the_pushed_price_less_the_fee() public view {
        assertEq(pools[0].quote(true, 400e6), 0.997e18, "$400 buys 0.997 of a $400 stock after 0.3%");
        assertEq(pools[1].quote(false, 1e18), 199.4e6, "one $200 share sells for $199.40");
    }

    function test_stale_price_stops_swaps() public {
        vm.warp(block.timestamp + 301);
        vm.expectRevert(TestPool.StalePrice.selector);
        pools[0].quote(true, 1e6);
    }

    function test_only_the_pool_mints() public {
        vm.expectRevert(TestStock.NotMinter.selector);
        st[0].mint(kemi, 1e18);
    }

    function test_unpaid_swap_reverts() public {
        Freeloader f = new Freeloader();
        bool usdFirst = address(usdc) == pools[0].token0();
        vm.expectRevert(TestPool.NotPaid.selector);
        f.take(pools[0], usdFirst);
    }

    function test_zap_round_trip_through_test_pools() public {
        address[] memory t = new address[](3);
        for (uint256 k; k < 3; ++k) t[k] = address(st[k]);
        for (uint256 a; a < 3; ++a) {
            for (uint256 b = a + 1; b < 3; ++b) if (t[b] < t[a]) (t[a], t[b]) = (t[b], t[a]);
        }
        uint16[] memory w = new uint16[](3);
        (w[0], w[1], w[2]) = (3400, 3300, 3300);
        uint256[] memory seed = new uint256[](3);
        uint256[] memory s = new uint256[](3);
        uint16[] memory f = new uint16[](3);
        for (uint256 k; k < 3; ++k) {
            uint256 p18 = prices.price(t[k]);
            seed[k] = uint256(100e18) * w[k] / 10_000 * 1e18 / p18 + 1; // a $100 seed by weight
            f[k] = 10_000;
        }
        // the creator buys the seed through the pools, as the app's create flow would
        for (uint256 k; k < 3; ++k) {
            TestStock(t[k]).approve(address(factory), type(uint256).max);
            _buy(TestPool(_poolOf(t[k])), seed[k]);
        }
        BasketFactory.NewBasket memory p;
        p.name = "Testnet Two";
        p.symbol = "TT2";
        p.thesis = "A testnet basket of two stand-in stocks, bought through their test pools at the pushed price.";
        p.tokens = t;
        p.weightsBps = w;
        p.seedAmounts = seed;
        p.creatorFeeBps = 50;
        p.mode = BasketVault.Mode.RIDER;
        BasketVault v = BasketVault(factory.createBasket(p));
        address[] memory vt = v.tokens();
        uint256[] memory h = v.holdings();
        for (uint256 k; k < vt.length; ++k) s[k] = h[k] * prices.price(vt[k]) / 1e18;

        vm.startPrank(kemi);
        uint256 shares = zap.zapIn(address(v), 1_000e6, s, f, 1, kemi);
        assertGt(shares, 0, "shares minted");
        assertEq(v.balanceOf(kemi), shares);
        v.approve(address(zap), shares);
        uint256 out = zap.zapOut(address(v), shares, f, 1, kemi);
        vm.stopPrank();
        assertApproxEqRel(out, 1_000e6, 0.02e18, "back near $1,000 less fees");
    }

    // buys at least `amount` of a stock for this contract through its pool
    function _buy(TestPool pool, uint256 amount) internal {
        uint256 usdIn = amount * pool.price() / 1e18 * 10_000 / 9_970 + 2;
        usdc.mint(address(this), usdIn);
        pool.swap(address(this), address(usdc) == pool.token0(), int256(usdIn), 0, "");
    }

    function _poolOf(address token) internal view returns (address) {
        for (uint256 k; k < 3; ++k) if (token == address(st[k])) return address(pools[k]);
        revert();
    }

    function uniswapV3SwapCallback(int256 a0, int256 a1, bytes calldata) external {
        TestPool pool = TestPool(msg.sender);
        if (a0 > 0) MockStock(pool.token0()).transfer(msg.sender, uint256(a0));
        if (a1 > 0) MockStock(pool.token1()).transfer(msg.sender, uint256(a1));
    }
}

contract Freeloader {
    function take(TestPool pool, bool usdIsToken0) external {
        pool.swap(address(this), usdIsToken0, 100e6, 0, "");
    }

    function uniswapV3SwapCallback(int256, int256, bytes calldata) external {}
}
