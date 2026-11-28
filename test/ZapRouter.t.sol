// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {BasketFactory} from "../contracts/BasketFactory.sol";
import {BasketVault} from "../contracts/BasketVault.sol";
import {ZapRouter} from "../contracts/ZapRouter.sol";
import {MockStock} from "../contracts/mocks/MockStock.sol";
import {MockPriceAdapter} from "../contracts/mocks/MockPriceAdapter.sol";
import {MockV3Pool} from "../contracts/mocks/MockV3Pool.sol";
import {IPoolManager} from "../contracts/ZapRouter.sol";

/// Zaps with USDG (6 decimals) into a basket of three 18-decimal stocks, through v3-style pools.
abstract contract ZapFixture is Test {
    MockPriceAdapter prices;
    BasketFactory factory;
    ZapRouter zap;
    MockStock usdg;
    MockStock[3] st;
    MockV3Pool[3] pools;
    uint256[3] px = [uint256(150e18), 700e18, 400e18]; // NVDA, SPY, TSLA in dollars
    BasketVault v;
    address creator = makeAddr("creator");
    address treasury = makeAddr("treasury");
    address kemi = makeAddr("kemi");

    function setUp() public virtual {
        prices = new MockPriceAdapter();
        factory = new BasketFactory(address(this), prices);
        usdg = new MockStock("Global Dollar", "USDG", 6);
        zap = new ZapRouter(address(this), usdg, address(factory), IPoolManager(address(0)), treasury);
        factory.setZapper(address(zap));
        string[3] memory names = ["NVDA", "SPY", "TSLA"];
        for (uint256 i; i < 3; ++i) {
            st[i] = new MockStock(names[i], names[i], 18);
            prices.set(address(st[i]), px[i]);
            factory.setToken(address(st[i]), i == 1 ? BasketFactory.Kind.FUND : BasketFactory.Kind.STOCK, true);
            // a pool of (stock, USDG) at the stock's price, 0.3% fee, either token order
            bool usdFirst = address(usdg) < address(st[i]);
            uint256 rawPx = px[i] / 1e12; // USDG raw (6 dp) per stock raw (18 dp), × 1e18
            pools[i] = usdFirst
                ? new MockV3Pool(address(usdg), address(st[i]), 1e36 / rawPx, 30)
                : new MockV3Pool(address(st[i]), address(usdg), rawPx, 30);
            st[i].mint(address(pools[i]), 1_000_000e18);
            usdg.mint(address(pools[i]), 1_000_000_000e6);
            zap.setRoutes(address(st[i]), v3(address(pools[i])));
            st[i].mint(creator, 1_000e18);
            vm.prank(creator);
            st[i].approve(address(factory), type(uint256).max);
        }
        // the basket: 34/33/33, seeded with $100, creator fee 0.5%
        MockStock[3] memory s = st;
        uint16[3] memory w = [uint16(3400), 3300, 3300];
        for (uint256 i; i < 3; ++i) {
            for (uint256 j = i + 1; j < 3; ++j) {
                if (address(s[j]) < address(s[i])) (s[i], s[j], w[i], w[j]) = (s[j], s[i], w[j], w[i]);
            }
        }
        BasketFactory.NewBasket memory p;
        p.name = "Core Three";
        p.symbol = "CORE3";

        p.thesis = "A test thesis: these stocks belong together for reasons this test does not need to argue.";
        p.tokens = new address[](3);
        p.weightsBps = new uint16[](3);
        p.seedAmounts = new uint256[](3);
        for (uint256 i; i < 3; ++i) {
            p.tokens[i] = address(s[i]);
            p.weightsBps[i] = w[i];
            p.seedAmounts[i] = uint256(100e18) * w[i] / 10_000 * 1e18 / prices.price(address(s[i])) + 1;
        }
        p.creatorFeeBps = 50;
        p.mode = BasketVault.Mode.RIDER;
        vm.prank(creator);
        v = BasketVault(factory.createBasket(p));

        usdg.mint(kemi, 10_000e6);
        vm.prank(kemi);
        usdg.approve(address(zap), type(uint256).max);
    }

    function v3(address pool) internal pure returns (ZapRouter.Route[] memory r) {
        r = new ZapRouter.Route[](1);
        r[0].pool = pool;
    }

    function all1() internal pure returns (uint16[] memory f) {
        f = new uint16[](3);
        for (uint256 i; i < 3; ++i) f[i] = 10_000;
    }

    /// The app's split: each token's dollar value inside one share.
    function split() internal view returns (uint256[] memory s) {
        address[] memory toks = v.tokens();
        uint256[] memory h = v.holdings();
        s = new uint256[](toks.length);
        for (uint256 i; i < toks.length; ++i) s[i] = h[i] * prices.price(toks[i]) / 1e18;
    }

}

/// Zaps with USDG into a basket of three stocks, through v3-style pools.
contract ZapRouterTest is ZapFixture {
    function test_zap_in_mints_what_was_bought_and_pays_fees() public {
        uint256 supply0 = v.totalSupply();
        uint256[] memory s = split();
        vm.prank(kemi);
        uint256 shares = zap.zapIn(address(v), 1_000e6, s, all1(), 1, kemi);
        // $1,000 − 0.2% − 0.5% − 0.3% pool fee ≈ $990 at $10 a share ≈ 99 shares
        assertApproxEqRel(shares, 99e18, 0.003e18, "about 99 shares");
        assertEq(v.balanceOf(kemi), shares);
        assertEq(v.totalSupply(), supply0 + shares);
        assertEq(usdg.balanceOf(treasury), 2e6, "0.20% protocol");
        assertEq(usdg.balanceOf(creator), 5e6, "0.50% creator");
        assertEq(usdg.balanceOf(address(zap)), 0, "router keeps nothing");
        for (uint256 i; i < 3; ++i) assertEq(st[i].balanceOf(address(zap)), 0, "router keeps no stock");
    }

    function test_leftover_stock_goes_back_to_the_buyer() public {
        uint256[] memory s = split();
        s[0] = s[0] * 2; // a lopsided split: too much of the first stock
        vm.prank(kemi);
        zap.zapIn(address(v), 1_000e6, s, all1(), 1, kemi);
        address first = v.tokens()[0];
        assertGt(MockStock(first).balanceOf(kemi), 0, "the extra came back");
        assertEq(MockStock(first).balanceOf(address(zap)), 0);
    }

    function test_min_shares_protects_the_buyer() public {
        uint256[] memory s = split();
        vm.prank(kemi);
        vm.expectRevert();
        zap.zapIn(address(v), 1_000e6, s, all1(), 100e18, kemi); // can't reach 100 shares after fees
    }

    function test_zap_out_sells_everything_for_usdg() public {
        vm.startPrank(kemi);
        uint256 shares = zap.zapIn(address(v), 1_000e6, split(), all1(), 1, kemi);
        v.approve(address(zap), shares);
        uint256 before = usdg.balanceOf(kemi);
        uint256 out = zap.zapOut(address(v), shares, all1(), 1, kemi);
        vm.stopPrank();
        // ≈ $990 of stock, less 0.3% pool fee and 0.2% protocol
        assertApproxEqRel(out, 985e6, 0.003e18);
        assertEq(usdg.balanceOf(kemi) - before, out);
        assertEq(v.balanceOf(kemi), 0);
        assertEq(usdg.balanceOf(address(zap)), 0);
    }

    function test_min_out_protects_the_seller() public {
        vm.startPrank(kemi);
        uint256 shares = zap.zapIn(address(v), 1_000e6, split(), all1(), 1, kemi);
        v.approve(address(zap), shares);
        vm.expectRevert();
        zap.zapOut(address(v), shares, all1(), 1_000e6, kemi);
        vm.stopPrank();
    }

    function test_paused_stock_blocks_zap_out_not_redeem_in_kind() public {
        uint256[] memory s = split();
        vm.prank(kemi);
        uint256 shares = zap.zapIn(address(v), 1_000e6, s, all1(), 1, kemi);
        st[0].setPaused(true);
        vm.startPrank(kemi);
        v.approve(address(zap), shares);
        vm.expectRevert(abi.encodeWithSelector(ZapRouter.TokenUnavailable.selector, address(st[0])));
        zap.zapOut(address(v), shares, all1(), 1, kemi);
        v.redeem(shares, kemi, new uint256[](3)); // in kind still works; the paused part is set aside
        vm.stopPrank();
    }

    function test_only_the_active_pool_can_call_back() public {
        vm.expectRevert(ZapRouter.NotPool.selector);
        zap.uniswapV3SwapCallback(1e6, 0, abi.encode(address(usdg)));
        vm.prank(address(pools[0]));
        vm.expectRevert(ZapRouter.NotPool.selector);
        zap.uniswapV3SwapCallback(1e6, 0, abi.encode(address(usdg)));
    }

    function test_a_pool_cannot_take_more_than_the_swap() public {
        pools[0].setGreedy(true);
        uint256[] memory s = split();
        vm.prank(kemi);
        vm.expectRevert();
        zap.zapIn(address(v), 1_000e6, s, all1(), 1, kemi);
    }

    function test_owner_sets_only_real_pairs() public {
        vm.expectRevert(abi.encodeWithSelector(ZapRouter.BadRoute.selector, address(st[0])));
        zap.setRoutes(address(st[0]), v3(address(pools[1]))); // SPY's pool for NVDA
        vm.prank(kemi);
        vm.expectRevert();
        zap.setRoutes(address(st[0]), v3(address(pools[0])));
        ZapRouter.Route[] memory v4r = new ZapRouter.Route[](1);
        v4r[0].v4 = true;
        vm.expectRevert(abi.encodeWithSelector(ZapRouter.BadRoute.selector, address(st[0])));
        zap.setRoutes(address(st[0]), v4r); // no v4 on this chain
        zap.setRoutes(address(st[0]), new ZapRouter.Route[](0)); // zaps off for that stock
        uint256[] memory s = split();
        vm.prank(kemi);
        vm.expectRevert(abi.encodeWithSelector(ZapRouter.NoPool.selector, address(st[0])));
        zap.zapIn(address(v), 1_000e6, s, all1(), 1, kemi);
    }

    function test_two_routes_split_an_order() public {
        // a second, identical pool for the first stock; send 60% through the first
        MockStock t = st[0];
        bool usdFirst = address(usdg) < address(t);
        uint256 rawPx = px[0] / 1e12;
        MockV3Pool second = usdFirst ? new MockV3Pool(address(usdg), address(t), 1e36 / rawPx, 30) : new MockV3Pool(address(t), address(usdg), rawPx, 30);
        t.mint(address(second), 1_000_000e18);
        usdg.mint(address(second), 1_000_000_000e6);
        ZapRouter.Route[] memory r = new ZapRouter.Route[](2);
        r[0].pool = address(pools[0]);
        r[1].pool = address(second);
        zap.setRoutes(address(t), r);
        address[] memory toks = v.tokens();
        uint16[] memory f = all1();
        for (uint256 i; i < 3; ++i) if (toks[i] == address(t)) f[i] = 6_000;
        uint256[] memory s = split();
        uint256 before = t.balanceOf(address(second));
        vm.prank(kemi);
        uint256 shares = zap.zapIn(address(v), 1_000e6, s, f, 1, kemi);
        assertGt(shares, 0);
        assertLt(t.balanceOf(address(second)), before, "the second pool sold some");
    }

    function test_zap_create_buys_the_seed_and_makes_you_the_creator() public {
        BasketFactory.NewBasket memory p;
        p.name = "Dollar Made";
        p.symbol = "DLR";

        p.thesis = "A test thesis: these stocks belong together for reasons this test does not need to argue.";
        p.tokens = v.tokens();
        p.weightsBps = new uint16[](3);
        (p.weightsBps[0], p.weightsBps[1], p.weightsBps[2]) = (5000, 2500, 2500); // far from 34/33/33: no clone
        p.seedAmounts = new uint256[](3);
        p.mode = BasketVault.Mode.RIDER;
        vm.prank(kemi);
        BasketVault b = BasketVault(zap.zapCreate(p, 50e6, all1(), 1));
        assertEq(b.creator(), kemi, "kemi is the creator");
        assertGt(b.balanceOf(kemi), 4.8e18, "about $49.75 of seed: ~4.9 shares (less the dead shares)");
        assertEq(usdg.balanceOf(treasury), 0.1e6, "0.20% protocol");
        assertEq(usdg.balanceOf(address(zap)), 0);
        for (uint256 i; i < 3; ++i) assertEq(st[i].balanceOf(address(zap)), 0);
    }

    function test_zap_create_is_held_to_the_factory_rules() public {
        BasketFactory.NewBasket memory p;
        p.name = "Too Small";
        p.symbol = "TINY";

        p.thesis = "A test thesis: these stocks belong together for reasons this test does not need to argue.";
        p.tokens = v.tokens();
        p.weightsBps = new uint16[](3);
        (p.weightsBps[0], p.weightsBps[1], p.weightsBps[2]) = (5000, 2500, 2500);
        p.seedAmounts = new uint256[](3);
        vm.prank(kemi);
        vm.expectRevert(); // $5 is under the $10 minimum seed
        zap.zapCreate(p, 5e6, all1(), 1);
    }

    function test_only_the_zapper_creates_for_someone_else() public {
        BasketFactory.NewBasket memory p;
        vm.prank(kemi);
        vm.expectRevert(BasketFactory.NotZapper.selector);
        factory.createBasketFor(p, kemi);
    }

    function test_not_a_basket() public {
        vm.prank(kemi);
        vm.expectRevert(abi.encodeWithSelector(ZapRouter.NotBasket.selector, address(usdg)));
        zap.zapIn(address(usdg), 1_000e6, new uint256[](3), new uint16[](3), 1, kemi);
    }

    function testFuzz_zap_round_trip_never_profits(uint64 amt) public {
        uint256 a = bound(uint256(amt), 10e6, 9_000e6);
        vm.startPrank(kemi);
        uint256 shares = zap.zapIn(address(v), a, split(), all1(), 1, kemi);
        v.approve(address(zap), shares);
        uint256 out = zap.zapOut(address(v), shares, all1(), 0, kemi);
        vm.stopPrank();
        assertLt(out, a, "a round trip costs fees, never earns");
        assertEq(usdg.balanceOf(address(zap)), 0);
    }
}
