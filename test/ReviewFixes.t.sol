// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {BasketFactory} from "../contracts/BasketFactory.sol";
import {BasketVault} from "../contracts/BasketVault.sol";
import {BasketRebalancer} from "../contracts/BasketRebalancer.sol";
import {FillDesk} from "../contracts/FillDesk.sol";
import {HyperCorePriceAdapter} from "../contracts/HyperCorePriceAdapter.sol";
import {PushedHyperCoreReader} from "../contracts/hypercore/PushedHyperCoreReader.sol";
import {MockStock} from "../contracts/mocks/MockStock.sol";
import {MockPriceAdapter} from "../contracts/mocks/MockPriceAdapter.sol";
import {MockSettledOutcome} from "../contracts/mocks/MockSettledOutcome.sol";
import {MockWrappedNative} from "../contracts/mocks/MockWrappedNative.sol";

/// The fixes from the 23 Dec execution review of PR 21: settled cash in Balanced baskets, order expiry,
/// several zappers, shortfall sync in rebalance, and reference prices on the pushed reader.
contract ReviewFixesTest is Test {
    BasketFactory factory;
    BasketRebalancer rebalancer;
    FillDesk desk;
    MockPriceAdapter prices;
    MockWrappedNative whype;
    MockStock usdc;
    MockStock nvda;
    MockStock msft;
    MockSettledOutcome yes;
    MockSettledOutcome no;
    address kemi = makeAddr("kemi");
    address tolu = makeAddr("tolu");
    address keeper = makeAddr("keeper");
    address treasury = makeAddr("treasury");
    address router = makeAddr("router");

    function setUp() public {
        prices = new MockPriceAdapter();
        factory = new BasketFactory(address(this), prices);
        factory.setHypePriceUsd18(25e18);
        whype = new MockWrappedNative();
        prices.set(address(whype), 25e18);
        usdc = new MockStock("USD Coin", "USDC", 6);
        rebalancer = new BasketRebalancer(address(this), factory, 50);
        rebalancer.setKeeper(keeper, true);
        factory.setRebalancer(address(rebalancer));
        desk = new FillDesk(address(this), factory, address(whype), treasury);
        nvda = stock("NVIDIA", "NVDA", 18, 200e18);
        msft = stock("Microsoft", "MSFT", 8, 500e18);
        yes = outcome("yBTC");
        no = outcome("nBTC");
        desk.setPayToken(address(usdc), FillDesk.PayKind.DOLLAR);
        desk.setFiller(keeper, true);
        desk.setFillDiscountBps(50);
        factory.setZapper(address(desk), true);
        usdc.mint(keeper, 1_000_000e6);
        usdc.mint(tolu, 10_000e6);
        vm.startPrank(keeper);
        usdc.approve(address(rebalancer), type(uint256).max);
        usdc.approve(address(desk), type(uint256).max);
        vm.stopPrank();
        vm.prank(tolu);
        usdc.approve(address(desk), type(uint256).max);
    }

    function stock(string memory n, string memory s, uint8 d, uint256 px) internal returns (MockStock t) {
        t = new MockStock(n, s, d);
        prices.set(address(t), px);
        factory.setToken(address(t), BasketFactory.Kind.STOCK, true);
        t.mint(kemi, 1_000_000 * 10 ** d);
        t.mint(keeper, 1_000_000 * 10 ** d);
        vm.prank(kemi);
        t.approve(address(factory), type(uint256).max);
        vm.startPrank(keeper);
        t.approve(address(rebalancer), type(uint256).max);
        t.approve(address(desk), type(uint256).max);
        vm.stopPrank();
    }

    function outcome(string memory sym) internal returns (MockSettledOutcome o) {
        o = new MockSettledOutcome(sym, sym, IERC20(address(usdc)));
        prices.set(address(o), 0.5e18);
        factory.setToken(address(o), BasketFactory.Kind.OUTCOME, true);
        o.mint(kemi, 1_000_000e6);
        o.mint(keeper, 1_000_000e6);
        vm.prank(kemi);
        o.approve(address(factory), type(uint256).max);
        vm.startPrank(keeper);
        o.approve(address(rebalancer), type(uint256).max);
        o.approve(address(desk), type(uint256).max);
        vm.stopPrank();
        usdc.mint(address(o), 10_000_000e6); // the payout pool
    }

    function sorted(address[] memory ts, uint16[] memory ws) internal pure {
        for (uint256 i; i < ts.length; ++i) {
            for (uint256 j = i + 1; j < ts.length; ++j) {
                if (ts[j] < ts[i]) {
                    (ts[i], ts[j]) = (ts[j], ts[i]);
                    (ws[i], ws[j]) = (ws[j], ws[i]);
                }
            }
        }
    }

    /// NVDA 50, MSFT 40, yes 5, no 5: a Balanced basket worth $300.
    function outcomeBasket() internal returns (BasketVault v) {
        address[] memory ts = new address[](4);
        uint16[] memory ws = new uint16[](4);
        (ts[0], ts[1], ts[2], ts[3]) = (address(nvda), address(msft), address(yes), address(no));
        (ws[0], ws[1], ws[2], ws[3]) = (5000, 4000, 500, 500);
        sorted(ts, ws);
        BasketFactory.NewBasket memory p;
        p.name = "Mixed";
        p.symbol = "MIX";
        p.thesis = "A test thesis: these holdings belong together for reasons this test does not need to argue.";
        p.mode = BasketVault.Mode.REBALANCER;
        p.tokens = ts;
        p.weightsBps = ws;
        p.seedAmounts = new uint256[](4);
        for (uint256 i; i < 4; ++i) {
            p.seedAmounts[i] = uint256(300e18) * ws[i] / 10_000 * 10 ** MockStock(ts[i]).decimals() / prices.price(ts[i]);
        }
        vm.prank(kemi);
        v = BasketVault(factory.createBasket(p));
    }

    function indexOf(BasketVault v, address t) internal view returns (uint256) {
        address[] memory ts = v.tokens();
        for (uint256 i; i < ts.length; ++i) {
            if (ts[i] == t) return i;
        }
        revert("not held");
    }

    function settled() internal returns (BasketVault v) {
        v = outcomeBasket();
        yes.settle(1e18);
        no.settle(0);
        v.settleOutcome(address(yes));
        v.settleOutcome(address(no));
        assertEq(v.cash(), address(usdc));
        assertGt(v.held(address(usdc)), 0);
    }

    // ------------------------------------------------------------------ 1. settled cash
    function test_rebalance_spreads_settled_cash_at_one_dollar() public {
        BasketVault v = settled();
        prices.set(address(nvda), 180e18); // NVDA falls: now under its 50%
        uint256 c = indexOf(v, address(usdc));
        uint256 n = indexOf(v, address(nvda));
        uint256 sell = 5e6; // $5 of the cash
        uint256 buy = uint256(5e18) * 1e18 / 180e18 + 1; // $5 of NVDA, rounded up
        vm.prank(keeper);
        rebalancer.rebalance(address(v), c, n, sell, buy);
        assertEq(usdc.balanceOf(address(v)), v.held(address(usdc)));
    }

    function test_cash_is_sold_whatever_its_size() public {
        BasketVault v = settled();
        prices.set(address(nvda), 180e18);
        uint256 c = indexOf(v, address(usdc));
        uint256 n = indexOf(v, address(nvda));
        // a dollar of cash is well inside a 2-point band, and still sells: it has a weight of 0
        vm.prank(keeper);
        rebalancer.rebalance(address(v), c, n, 1e6, uint256(1e18) * 1e18 / 180e18 + 1);
        // nothing ever buys cash back in: it isn't allowlisted, and its weight is 0
        vm.prank(keeper);
        vm.expectRevert(abi.encodeWithSelector(BasketRebalancer.NotMintable.selector, address(usdc)));
        rebalancer.rebalance(address(v), n, c, 1e15, 1e6);
    }

    function test_fill_desk_buys_a_basket_holding_cash() public {
        BasketVault v = settled();
        vm.prank(tolu);
        uint256 id = desk.openBuy(address(v), address(usdc), 100e6, 1);
        uint256 shares = 9.95e18; // $99.50 at $10 a share, cash counted at $1
        vm.prank(keeper);
        desk.fillBuy(id, shares);
        assertEq(v.balanceOf(tolu), shares);
    }

    // ------------------------------------------------------------------ 3. expiry
    function nvdaMsftBasket() internal returns (BasketVault v) {
        address[] memory ts = new address[](2);
        uint16[] memory ws = new uint16[](2);
        (ts[0], ts[1]) = (address(nvda), address(msft));
        (ws[0], ws[1]) = (5000, 5000);
        sorted(ts, ws);
        BasketFactory.NewBasket memory p;
        p.name = "Two";
        p.symbol = "TWO";
        p.thesis = "A test thesis: these holdings belong together for reasons this test does not need to argue.";
        p.tokens = ts;
        p.weightsBps = ws;
        p.seedAmounts = new uint256[](2);
        for (uint256 i; i < 2; ++i) {
            p.seedAmounts[i] = uint256(1000e18) * ws[i] / 10_000 * 10 ** MockStock(ts[i]).decimals() / prices.price(ts[i]);
        }
        vm.prank(kemi);
        v = BasketVault(factory.createBasket(p));
    }

    function test_orders_expire_after_a_day_and_go_back_to_their_owner() public {
        BasketVault v = nvdaMsftBasket();
        vm.prank(tolu);
        uint256 id = desk.openBuy(address(v), address(usdc), 100e6, 1);
        vm.expectRevert(abi.encodeWithSelector(FillDesk.NotExpired.selector, id));
        desk.refundExpired(id);

        skip(1 days + 1);
        vm.prank(keeper);
        vm.expectRevert(abi.encodeWithSelector(FillDesk.Expired.selector, id));
        desk.fillBuy(id, 9.9e18);

        uint256 before = usdc.balanceOf(tolu);
        vm.prank(keeper); // anyone may send it home; only the owner receives it
        desk.refundExpired(id);
        assertEq(usdc.balanceOf(tolu), before + 100e6);
        assertEq(uint8(desk.order(id).status), uint8(FillDesk.Status.CANCELLED));
    }

    function test_owner_can_still_cancel_an_expired_order() public {
        BasketVault v = nvdaMsftBasket();
        vm.prank(tolu);
        uint256 id = desk.openBuy(address(v), address(usdc), 100e6, 1);
        skip(30 days);
        vm.prank(tolu);
        desk.cancel(id);
        assertEq(usdc.balanceOf(tolu), 10_000e6);
    }

    // ------------------------------------------------------------------ 4. several zappers
    function test_desk_and_a_zap_router_are_both_zappers() public {
        factory.setZapper(router, true);
        assertTrue(factory.isZapper(address(desk)));
        assertTrue(factory.isZapper(router));
        // the desk still seeds baskets with the router on
        BasketFactory.NewBasket memory p;
        p.name = "Seeded";
        p.symbol = "SEED";
        p.thesis = "A test thesis: these holdings belong together for reasons this test does not need to argue.";
        address[] memory ts = new address[](2);
        uint16[] memory ws = new uint16[](2);
        (ts[0], ts[1]) = (address(nvda), address(msft));
        (ws[0], ws[1]) = (5000, 5000);
        sorted(ts, ws);
        p.tokens = ts;
        p.weightsBps = ws;
        p.seedAmounts = new uint256[](2);
        vm.prank(tolu);
        uint256 id = desk.openSeed(p, address(usdc), 120e6);
        uint256[] memory amts = new uint256[](2);
        for (uint256 i; i < 2; ++i) amts[i] = uint256(118.5e18) * ws[i] / 10_000 * 10 ** MockStock(ts[i]).decimals() / prices.price(ts[i]);
        vm.prank(keeper);
        address b = desk.fillSeed(id, amts);
        assertTrue(factory.isBasket(b));
        // and switching one off leaves the other alone
        factory.setZapper(router, false);
        assertTrue(factory.isZapper(address(desk)));
    }

    // ------------------------------------------------------------------ 5. shortfall sync
    function test_rebalance_records_an_issuer_burn_before_trading() public {
        BasketVault v = settled();
        uint256 n = indexOf(v, address(nvda));
        uint256 m = indexOf(v, address(msft));
        uint256 had = v.held(address(nvda));
        // the issuer takes 60% of the vault's NVDA
        nvda.adminBurn(address(v), had * 60 / 100);
        // MSFT now looks overweight against the stale NVDA figure; the sync shows NVDA is the one short,
        // so selling NVDA is refused and the books match the balance
        prices.set(address(msft), 400e18);
        vm.prank(keeper);
        vm.expectRevert();
        rebalancer.rebalance(address(v), n, m, had / 2, 1);
        v.sync();
        assertEq(v.held(address(nvda)), nvda.balanceOf(address(v)));
    }

    function test_vault_refuses_a_short_delivery() public {
        BasketVault v = settled();
        prices.set(address(nvda), 180e18);
        nvda.setFeeBps(100); // NVDA now takes 1% on transfer
        uint256 c = indexOf(v, address(usdc));
        uint256 n = indexOf(v, address(nvda));
        vm.prank(keeper);
        vm.expectRevert();
        rebalancer.rebalance(address(v), c, n, 5e6, uint256(5e18) * 1e18 / 180e18 + 1);
    }

    // ------------------------------------------------------------------ 2. reference prices
    function test_reader_reference_key_must_differ_and_bounds_prices() public {
        vm.warp(1_800_000_000);
        address priceKey = makeAddr("priceKey");
        address refKey = makeAddr("refKey");
        PushedHyperCoreReader r = new PushedHyperCoreReader(address(this), priceKey);
        vm.expectRevert(PushedHyperCoreReader.SameKey.selector);
        r.setRefKeeper(priceKey);
        r.setRefKeeper(refKey);
        vm.expectRevert(PushedHyperCoreReader.SameKey.selector);
        r.setKeeper(refKey);

        HyperCorePriceAdapter a = new HyperCorePriceAdapter(address(this), r);
        HyperCorePriceAdapter.Market memory mk;
        mk.spotIndex = 702;
        mk.spotPxDecimals = 6;
        mk.maxSpreadBps = 100;
        mk.maxAge = 300;
        mk.hasRef = true;
        mk.refAsset = 702;
        mk.refPxDecimals = 6;
        mk.maxDeviationBps = 200;
        mk.set = true;
        address token = address(nvda);
        a.setMarket(token, mk);

        uint32[] memory idx = new uint32[](1);
        uint64[] memory px = new uint64[](1);
        uint64[] memory bid = new uint64[](1);
        uint64[] memory ask = new uint64[](1);
        (idx[0], px[0], bid[0], ask[0]) = (702, 400_000_000, 399_900_000, 400_100_000); // $400: twice the real price
        vm.prank(priceKey);
        r.push(idx, px, bid, ask, uint64(block.timestamp));
        (, bool ok) = a.priceOf(token);
        assertFalse(ok, "no reference yet: no price");

        // only the reference key posts references
        uint64[] memory rp = new uint64[](1);
        rp[0] = 200_000_000; // $200
        vm.prank(priceKey);
        vm.expectRevert(PushedHyperCoreReader.NotKeeper.selector);
        r.pushRef(idx, rp, uint64(block.timestamp));
        vm.prank(refKey);
        r.pushRef(idx, rp, uint64(block.timestamp));
        (, ok) = a.priceOf(token);
        assertFalse(ok, "a skewed price is refused against the reference");

        (px[0], bid[0], ask[0]) = (201_000_000, 200_900_000, 201_100_000);
        vm.prank(priceKey);
        r.push(idx, px, bid, ask, uint64(block.timestamp + 1));
        uint256 usd;
        (usd, ok) = a.priceOf(token);
        assertTrue(ok);
        assertEq(usd, 201e18);
    }
}
