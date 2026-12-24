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
import {InverseToken} from "../contracts/InverseToken.sol";
import {MockHyperCore} from "../contracts/mocks/MockHyperCore.sol";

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
        factory.setHypePriceUsd18(40e18);
        usdg = new MockStock("Global Dollar", "USDG", 6);
        zap = new ZapRouter(address(this), usdg, address(factory), IPoolManager(address(0)), treasury);
        factory.setZapper(address(zap), true);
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


/// Minimal inverse-token stand-in for router tests: mints at $1 NAV and
/// redeems instantly up to a cash cap, queueing the rest for the seller.
contract MockInverseForZap is MockStock {
    MockStock public usdToken;
    uint256 public instantCapUsd;
    address public lastQueueReceiver;
    uint256 public lastQueuedShares;

    constructor(MockStock usd_) MockStock("Inverse NVDA", "iNVDA", 18) {
        usdToken = usd_;
        instantCapUsd = type(uint256).max;
    }

    bool public mintsPaused;
    bool public frozen;

    function seeded() external pure returns (bool) { return true; }
    function setInstantCapUsd(uint256 cap) external { instantCapUsd = cap; }
    function setMintsPaused(bool p) external { mintsPaused = p; }
    function setFrozen(bool f) external { frozen = f; }
    function breakerTripped() external pure returns (bool) { return false; }
    function woundDown() external pure returns (bool) { return false; }
    function isFrozen() external view returns (bool) { return frozen; }

    function mint(uint256 usd, uint256, address receiver) external returns (uint256 shares) {
        require(!mintsPaused && !frozen, "Paused");
        usdToken.transferFrom(msg.sender, address(this), usd);
        shares = usd * 1e12;
        _mint(receiver, shares);
    }

    function redeemUpToFor(uint256 shares, uint256, address payoutReceiver, address queueReceiver)
        external
        returns (uint256 payout, uint256 sharesRedeemed, uint256 sharesQueued)
    {
        uint256 grossUsd = shares / 1e12;
        payout = grossUsd < instantCapUsd ? grossUsd : instantCapUsd;
        sharesRedeemed = payout * 1e12;
        sharesQueued = shares - sharesRedeemed;
        if (sharesRedeemed > 0) _burn(msg.sender, sharesRedeemed);
        if (sharesQueued > 0) {
            _transfer(msg.sender, address(this), sharesQueued);
            lastQueueReceiver = queueReceiver;
            lastQueuedShares = sharesQueued;
        }
        if (payout > 0) usdToken.transfer(payoutReceiver, payout);
    }
}

/// Zaps with USDG into a basket of three stocks, through v3-style pools.
contract ZapRouterTest is ZapFixture {
    /// A partial fill's unspent dollars go back to whoever paid, not to the receiver of the shares.
    function test_zap_in_change_goes_to_the_payer() public {
        for (uint256 i; i < 3; ++i) pools[i].setFillBps(9900);
        address friend = makeAddr("friend");
        uint256 paid0 = usdg.balanceOf(kemi);
        uint256[] memory s = split(); // reads the basket: before the prank, which the next call uses
        uint16[] memory f = all1();
        vm.prank(kemi);
        zap.zapIn(address(v), 1_000e6, s, f, 1, friend);
        assertGt(v.balanceOf(friend), 0, "the friend gets the shares");
        assertEq(usdg.balanceOf(friend), 0, "and none of the change");
        assertApproxEqAbs(paid0 - usdg.balanceOf(kemi), 1_000e6 - 9.925e6, 0.01e6, "kemi gets 1% of the swapped dollars back");
        assertEq(usdg.balanceOf(address(zap)), 0, "router keeps nothing");
    }

    function test_zap_in_mints_what_was_bought_and_pays_fees() public {
        uint256 supply0 = v.totalSupply();
        uint256[] memory s = split();
        vm.prank(kemi);
        uint256 shares = zap.zapIn(address(v), 1_000e6, s, all1(), 1, kemi);
        // $1,000 - 0.25% basket fee - 0.5% creator - 0.3% pool fee, about $990 at $10 a share
        assertApproxEqRel(shares, 99e18, 0.003e18, "about 99 shares");
        assertEq(v.balanceOf(kemi), shares);
        assertEq(v.totalSupply(), supply0 + shares);
        assertEq(usdg.balanceOf(treasury), 2.5e6, "0.25% basket fee to Calathus");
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
        // about $990 of stock, less 0.3% pool fee and 0.25% basket fee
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
        assertGt(b.balanceOf(kemi), 4.8e18, "seed after 1% seed fee and pool fees, less dead shares");
        // 1% seed fee on $50 = $0.50, half to treasury, half refunded to creator.
        assertEq(usdg.balanceOf(treasury), 0.25e6, "half the 1% seed fee");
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

    function test_basket_fee_lower_instant_raise_timelocked_and_capped() public {
        assertEq(zap.basketFeeBps(), 25, "starts at 0.25%");
        // Fixed at 0.25%: it can never be raised above that.
        vm.expectRevert(ZapRouter.BadFee.selector);
        zap.queueRaise(26);
        // After a cut, a raise back to 0.25% queues for 72 hours.
        zap.lowerFee(15);
        assertEq(zap.basketFeeBps(), 15);
        zap.queueRaise(25);
        assertEq(zap.pendingBasketFeeBps(), 25);
        vm.expectRevert(ZapRouter.FeeRaiseNotDue.selector);
        zap.executeRaise();
        vm.warp(block.timestamp + 72 hours);
        zap.executeRaise();
        assertEq(zap.basketFeeBps(), 25);
        // Lowering is instant and cancels any queued raise.
        zap.lowerFee(10);
        assertEq(zap.basketFeeBps(), 10);
        zap.queueRaise(20);
        zap.lowerFee(5);
        assertEq(zap.pendingBasketFeeBps(), 0, "queued raise cancelled by a cut");
        vm.warp(block.timestamp + 72 hours);
        vm.expectRevert(ZapRouter.BadFee.selector);
        zap.executeRaise();
    }

    function test_zap_inverse_leg_mints_at_nav_and_queues_on_exit() public {
        MockInverseForZap inv = new MockInverseForZap(usdg);
        factory.setToken(address(inv), BasketFactory.Kind.INVERSE, true);
        prices.set(address(inv), 1e18);
        usdg.mint(address(inv), 100_000e6);
        // Basket: two stocks + inverse, sorted by address as the factory wants.
        address[3] memory toks = [address(st[0]), address(st[2]), address(inv)];
        uint16[3] memory w = [uint16(4000), 4000, 2000];
        for (uint256 i; i < 3; ++i) {
            for (uint256 j = i + 1; j < 3; ++j) {
                if (toks[j] < toks[i]) (toks[i], toks[j], w[i], w[j]) = (toks[j], toks[i], w[j], w[i]);
            }
        }
        BasketFactory.NewBasket memory p;
        p.name = "Long Short";
        p.symbol = "LS";
        p.thesis = "A test thesis: these stocks belong together for reasons this test does not need to argue.";
        p.tokens = new address[](3);
        p.weightsBps = new uint16[](3);
        p.seedAmounts = new uint256[](3);
        for (uint256 i; i < 3; ++i) {
            p.tokens[i] = toks[i];
            p.weightsBps[i] = w[i];
            p.seedAmounts[i] = uint256(1000e18) * w[i] / 10_000 * 1e18 / prices.price(toks[i]) + 1;
            MockStock(toks[i]).mint(creator, 10_000e18);
            vm.prank(creator);
            MockStock(toks[i]).approve(address(factory), type(uint256).max);
        }
        p.mode = BasketVault.Mode.RIDER;
        vm.prank(creator);
        BasketVault b = BasketVault(factory.createBasket(p));

        // Zap in $1,000: the inverse leg mints at NAV, no pool route needed.
        uint256[] memory splitB = new uint256[](3);
        address[] memory bt = b.tokens();
        uint256[] memory held = b.holdings();
        for (uint256 i; i < 3; ++i) splitB[i] = held[i] * prices.price(bt[i]) / 1e18;
        vm.prank(kemi);
        uint256 shares = zap.zapIn(address(b), 1_000e6, splitB, all1(), 1, kemi);
        assertGt(shares, 90e18);
        assertGt(inv.balanceOf(address(b)), 200e18, "inverse leg landed in the basket");
        assertEq(usdg.balanceOf(treasury), 2.5e6, "0.25% basket fee once");

        // Zap out with the inverse leg cash-capped: instant part pays through
        // the router (fee taken once on instant gross), rest queues for kemi.
        inv.setInstantCapUsd(50e6);
        vm.startPrank(kemi);
        b.approve(address(zap), shares);
        uint256 out = zap.zapOut(address(b), shares, all1(), 1, kemi);
        vm.stopPrank();
        assertGt(out, 700e6, "stock legs plus instant inverse part paid out");
        assertEq(inv.lastQueueReceiver(), kemi, "queued claim belongs to the seller");
        assertGt(inv.lastQueuedShares(), 0, "remainder queued, not lost");
        assertEq(usdg.balanceOf(address(zap)), 0, "router keeps nothing");
    }
    /// A real inverse token on the agent model inside a basket: the inverse leg mints at
    /// NAV on zap in, and on zap out the part cash cannot cover queues for the seller,
    /// with nothing stranded in the router.
    function test_zap_with_real_inverse_token() public {
        vm.warp(1_800_000_000);
        factory.setHypePriceUsd18(40e18);
        address agent = makeAddr("agent");
        MockHyperCore core = new MockHyperCore(address(usdg), 1);
        InverseToken inv = new InverseToken(
            "Inverse NVIDIA",
            "iNVDA",
            address(usdg),
            treasury,
            address(core),
            address(core),
            address(core),
            7,
            1,
            address(this)
        );
        core.setAccount(address(inv));
        core.setExists(true);
        inv.setAgent(0, agent);
        inv.setQuickExempt(address(zap), true); // as deploy-inverse.mjs does with ZAP_ROUTER
        factory.setToken(address(inv), BasketFactory.Kind.INVERSE, true);
        prices.set(address(inv), 1e18);
        // Seed the inverse token with the creator: $1,000 in, 990 shares out.
        usdg.mint(creator, 2_000e6);
        vm.startPrank(creator);
        usdg.approve(address(inv), type(uint256).max);
        inv.commitSeed(1_000e6);
        vm.stopPrank();
        inv.executeSeed();
        assertEq(inv.balanceOf(creator), 990e18);
        // The agent hedges: 10% stays as cash, the rest is margin, short = NAV.
        // Absolute times: under via-IR a test may read block.timestamp only once.
        vm.prank(agent);
        inv.bridgeToCore(891e6);
        vm.warp(1_800_000_006);
        core.advance(21);
        vm.prank(agent);
        inv.moveToPerp(891e6);
        vm.warp(1_800_000_012);
        core.advance(21);
        vm.prank(agent);
        core.agentTradeUsd(-990e6);
        vm.prank(agent);
        inv.checkpoint();

        address[3] memory toks = [address(st[0]), address(st[2]), address(inv)];
        uint16[3] memory w = [uint16(4000), 4000, 2000];
        for (uint256 i = 0; i < 3; ++i) {
            for (uint256 j = i + 1; j < 3; ++j) {
                if (toks[j] < toks[i]) (toks[i], toks[j], w[i], w[j]) = (toks[j], toks[i], w[j], w[i]);
            }
        }
        BasketFactory.NewBasket memory p;
        p.name = "Long Short Real";
        p.symbol = "LSR";
        p.thesis = "A test thesis: these stocks belong together for reasons this test does not need to argue.";
        p.tokens = new address[](3);
        p.weightsBps = new uint16[](3);
        p.seedAmounts = new uint256[](3);
        for (uint256 i = 0; i < 3; ++i) {
            p.tokens[i] = toks[i];
            p.weightsBps[i] = w[i];
            p.seedAmounts[i] = uint256(1000e18) * w[i] / 10_000 * 1e18 / prices.price(toks[i]) + 1;
            if (toks[i] != address(inv)) MockStock(toks[i]).mint(creator, 10_000e18);
            vm.prank(creator);
            MockStock(toks[i]).approve(address(factory), type(uint256).max);
        }
        p.mode = BasketVault.Mode.RIDER;
        vm.prank(creator);
        BasketVault b = BasketVault(factory.createBasket(p));
        uint256 invHeldBefore = inv.balanceOf(address(b));

        // Zap in $500: the inverse leg mints at NAV.
        uint256[] memory splitB = new uint256[](3);
        address[] memory bt = b.tokens();
        uint256[] memory held = b.holdings();
        for (uint256 i = 0; i < 3; ++i) splitB[i] = held[i] * prices.price(bt[i]) / 1e18;
        vm.prank(kemi);
        uint256 shares = zap.zapIn(address(b), 500e6, splitB, all1(), 1, kemi);
        assertGt(shares, 40e18, "zap-in succeeded");
        assertGt(inv.balanceOf(address(b)), invHeldBefore, "inverse leg landed in basket");
        assertEq(inv.balanceOf(address(zap)), 0, "router holds no inverse shares");

        // Zap out: uncovered inverse remainder queues for kemi, none strands.
        vm.startPrank(kemi);
        b.approve(address(zap), shares);
        uint256 out = zap.zapOut(address(b), shares, all1(), 1, kemi);
        vm.stopPrank();
        assertGt(out, 300e6);
        // The creator's bigger exit exceeds the inverse leg's cash: the
        // uncovered remainder queues for the creator instead of stranding.
        uint256 creatorShares = b.balanceOf(creator);
        vm.startPrank(creator);
        b.approve(address(zap), creatorShares);
        zap.zapOut(address(b), creatorShares, all1(), 1, creator);
        vm.stopPrank();
        assertGt(inv.queuedShares(), 0, "remainder queued for the seller");
        assertEq(inv.balanceOf(address(zap)), 0, "no inverse shares stranded in router");
        assertEq(usdg.balanceOf(address(zap)), 0, "router keeps nothing");
    }


    // ------------------------------------------------- basket buys waiting on a paused leg
    function _longShort() internal returns (BasketVault b, MockInverseForZap inv, uint256[] memory split) {
        inv = new MockInverseForZap(usdg);
        factory.setToken(address(inv), BasketFactory.Kind.INVERSE, true);
        prices.set(address(inv), 1e18);
        usdg.mint(address(inv), 100_000e6);
        address[3] memory toks = [address(st[0]), address(st[2]), address(inv)];
        uint16[3] memory w = [uint16(4000), 4000, 2000];
        for (uint256 i; i < 3; ++i) {
            for (uint256 j = i + 1; j < 3; ++j) {
                if (toks[j] < toks[i]) (toks[i], toks[j], w[i], w[j]) = (toks[j], toks[i], w[j], w[i]);
            }
        }
        BasketFactory.NewBasket memory p;
        p.name = "Long Short";
        p.symbol = "LS";
        p.thesis = "A test thesis: these stocks belong together for reasons this test does not need to argue.";
        p.tokens = new address[](3);
        p.weightsBps = new uint16[](3);
        p.seedAmounts = new uint256[](3);
        for (uint256 i; i < 3; ++i) {
            p.tokens[i] = toks[i];
            p.weightsBps[i] = w[i];
            p.seedAmounts[i] = uint256(1000e18) * w[i] / 10_000 * 1e18 / prices.price(toks[i]) + 1;
            MockStock(toks[i]).mint(creator, 10_000e18);
            vm.prank(creator);
            MockStock(toks[i]).approve(address(factory), type(uint256).max);
        }
        p.mode = BasketVault.Mode.RIDER;
        vm.prank(creator);
        b = BasketVault(factory.createBasket(p));
        split = new uint256[](3);
        address[] memory bt = b.tokens();
        uint256[] memory held = b.holdings();
        for (uint256 i; i < 3; ++i) split[i] = held[i] * prices.price(bt[i]) / 1e18;
    }

    /// One paused i token no longer fails the whole basket buy: it waits and is filled when
    /// the leg reopens (19 Dec sim: 0.7-4.9% of basket buys failed on a paused leg).
    function test_basket_buy_waits_for_a_paused_leg_and_fills_later() public {
        (BasketVault b, MockInverseForZap inv, uint256[] memory split) = _longShort();
        inv.setMintsPaused(true);
        assertFalse(zap.legsOpen(address(b)));
        vm.prank(kemi);
        vm.expectRevert(bytes("Paused"));
        zap.zapIn(address(b), 1_000e6, split, all1(), 1, kemi);
        uint256 cash = usdg.balanceOf(kemi);
        vm.prank(kemi);
        (uint256 shares, uint256 id) = zap.zapInOrQueue(address(b), 1_000e6, split, all1(), 1, kemi);
        assertEq(shares, 0);
        assertEq(id, 0);
        assertEq(usdg.balanceOf(kemi), cash - 1_000e6);
        assertEq(zap.queuedZapUsd(), 1_000e6);
        assertEq(usdg.balanceOf(address(zap)), 1_000e6, "the router holds the waiting dollars");
        assertEq(usdg.balanceOf(treasury), 0, "no fee until it is filled");
        vm.expectRevert(ZapRouter.LegsClosed.selector);
        zap.fillQueuedZap(0);

        inv.setMintsPaused(false);
        shares = zap.fillQueuedZap(0); // anyone (a keeper) can fill it
        assertGt(shares, 90e18);
        assertEq(b.balanceOf(kemi), shares, "shares go to the buyer");
        assertEq(zap.queuedZapUsd(), 0);
        assertEq(usdg.balanceOf(address(zap)), 0, "nothing left in the router");
        assertEq(usdg.balanceOf(treasury), 2.5e6, "0.25% basket fee, charged at the fill");
        assertEq(zap.queuedZapHead(), 1);
        vm.expectRevert(ZapRouter.AlreadyDone.selector);
        zap.fillQueuedZap(0);
    }

    function test_basket_buy_or_queue_buys_at_once_when_legs_are_open() public {
        (BasketVault b,, uint256[] memory split) = _longShort();
        vm.prank(kemi);
        (uint256 shares, uint256 id) = zap.zapInOrQueue(address(b), 1_000e6, split, all1(), 1, kemi);
        assertGt(shares, 90e18);
        assertEq(id, type(uint256).max);
        assertEq(zap.queuedZapCount(), 0);
    }

    function test_frozen_leg_also_waits() public {
        (BasketVault b, MockInverseForZap inv, uint256[] memory split) = _longShort();
        inv.setFrozen(true);
        vm.prank(kemi);
        (, uint256 id) = zap.zapInOrQueue(address(b), 500e6, split, all1(), 1, kemi);
        assertEq(id, 0);
        inv.setFrozen(false);
        assertGt(zap.fillQueuedZap(0), 0);
    }

    function test_waiting_basket_buy_can_be_taken_back_after_an_hour() public {
        (BasketVault b, MockInverseForZap inv, uint256[] memory split) = _longShort();
        inv.setMintsPaused(true);
        uint256 cash = usdg.balanceOf(kemi);
        vm.prank(kemi);
        zap.zapInOrQueue(address(b), 1_000e6, split, all1(), 1, kemi);
        vm.prank(kemi);
        vm.expectRevert(ZapRouter.NotDue.selector);
        zap.cancelQueuedZap(0);
        vm.warp(block.timestamp + 1 hours);
        vm.prank(creator);
        vm.expectRevert(ZapRouter.NotPayer.selector);
        zap.cancelQueuedZap(0);
        vm.prank(kemi);
        zap.cancelQueuedZap(0);
        assertEq(usdg.balanceOf(kemi), cash, "every dollar back");
        assertEq(zap.queuedZapUsd(), 0);
        inv.setMintsPaused(false);
        vm.expectRevert(ZapRouter.AlreadyDone.selector);
        zap.fillQueuedZap(0);
    }

    function test_waiting_basket_buy_keeps_its_minimum() public {
        (BasketVault b, MockInverseForZap inv, uint256[] memory split) = _longShort();
        inv.setMintsPaused(true);
        vm.prank(kemi);
        zap.zapInOrQueue(address(b), 1_000e6, split, all1(), 1_000e18, kemi);
        inv.setMintsPaused(false);
        vm.expectRevert();
        zap.fillQueuedZap(0); // too few shares: stays queued for the buyer to take back
        assertEq(zap.queuedZapUsd(), 1_000e6);
    }
}
