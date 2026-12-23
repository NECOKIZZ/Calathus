// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {BasketFactory} from "../contracts/BasketFactory.sol";
import {BasketVault} from "../contracts/BasketVault.sol";
import {FillDesk} from "../contracts/FillDesk.sol";
import {MockStock} from "../contracts/mocks/MockStock.sol";
import {MockPriceAdapter} from "../contracts/mocks/MockPriceAdapter.sol";
import {MockWrappedNative} from "../contracts/mocks/MockWrappedNative.sol";

/// Elysium: buying and seeding baskets with HYPE or USDC, filled in kind by a keeper held to the adapter.
contract FillDeskTest is Test {
    BasketFactory factory;
    MockPriceAdapter prices;
    FillDesk desk;
    MockWrappedNative whype;
    MockStock usdc;
    MockStock nvda;
    MockStock msft;
    MockStock amd;
    address kemi = makeAddr("kemi"); //       basket creator
    address tolu = makeAddr("tolu"); //       buyer
    address ada = makeAddr("ada"); //         seeds a basket
    address filler = makeAddr("filler");
    address treasury = makeAddr("treasury");

    function setUp() public {
        prices = new MockPriceAdapter();
        factory = new BasketFactory(address(this), prices);
        factory.setHypePriceUsd18(25e18);
        whype = new MockWrappedNative();
        prices.set(address(whype), 25e18); // HYPE $25
        usdc = new MockStock("USD Coin", "USDC", 6);
        nvda = stock("NVIDIA", "NVDA", 18, 200e18);
        msft = stock("Microsoft", "MSFT", 8, 500e18);
        amd = stock("AMD", "AMD", 18, 150e18);
        desk = new FillDesk(address(this), factory, address(whype), treasury);
        factory.setZapper(address(desk), true);
        desk.setPayToken(address(usdc), FillDesk.PayKind.DOLLAR);
        desk.setFiller(filler, true);
        desk.setFillDiscountBps(50);
        vm.deal(tolu, 1000 ether);
        vm.deal(ada, 1000 ether);
        usdc.mint(ada, 10_000e6);
        usdc.mint(tolu, 10_000e6);
        vm.prank(ada);
        usdc.approve(address(desk), type(uint256).max);
        vm.prank(tolu);
        usdc.approve(address(desk), type(uint256).max);
    }

    function stock(string memory n, string memory s, uint8 d, uint256 px) internal returns (MockStock t) {
        t = new MockStock(n, s, d);
        prices.set(address(t), px);
        factory.setToken(address(t), BasketFactory.Kind.STOCK, true);
        t.mint(kemi, 1_000_000 * 10 ** d);
        t.mint(filler, 1_000_000 * 10 ** d);
        vm.prank(kemi);
        t.approve(address(factory), type(uint256).max);
    }

    function approveFiller() internal {
        MockStock[3] memory ts = [nvda, msft, amd];
        for (uint256 i; i < 3; ++i) {
            vm.prank(filler);
            ts[i].approve(address(desk), type(uint256).max);
        }
    }

    /// NVDA 40, MSFT 30, AMD 30, sorted, worth `usd` at today's prices.
    function params(uint256 usd) internal view returns (BasketFactory.NewBasket memory p) {
        MockStock[3] memory ts = [nvda, msft, amd];
        uint16[3] memory ws = [uint16(4000), 3000, 3000];
        for (uint256 i; i < 3; ++i) {
            for (uint256 j = i + 1; j < 3; ++j) {
                if (address(ts[j]) < address(ts[i])) {
                    (ts[i], ts[j]) = (ts[j], ts[i]);
                    (ws[i], ws[j]) = (ws[j], ws[i]);
                }
            }
        }
        p.name = "AI Kings";
        p.symbol = "AIK";
        p.thesis = "A test thesis: these stocks belong together for reasons this test does not need to argue.";
        p.creatorFeeBps = 25;
        p.tokens = new address[](3);
        p.weightsBps = new uint16[](3);
        p.seedAmounts = new uint256[](3);
        for (uint256 i; i < 3; ++i) {
            p.tokens[i] = address(ts[i]);
            p.weightsBps[i] = ws[i];
            p.seedAmounts[i] = usd * ws[i] / 10_000 * 10 ** ts[i].decimals() / prices.price(address(ts[i]));
        }
    }

    /// kemi's $1,000 basket: 100 shares at $10.
    function kemiBasket() internal returns (BasketVault v) {
        BasketFactory.NewBasket memory p = params(1000e18);
        vm.prank(kemi);
        v = BasketVault(factory.createBasket(p));
    }

    // ------------------------------------------------------------------ buys
    function test_buyWithHype() public {
        BasketVault v = kemiBasket();
        approveFiller();
        vm.prank(tolu);
        uint256 id = desk.openBuyWithHype{value: 4 ether}(address(v), 9.9e18); // $100
        assertEq(whype.balanceOf(address(desk)), 4 ether);
        // net to filler: $100 - 0.25% - 0.25% = $99.50; at 0.5% discount it must deliver $99.0025+
        vm.prank(filler);
        desk.fillBuy(id, 9.92e18);
        assertEq(v.balanceOf(tolu), 9.92e18);
        assertEq(whype.balanceOf(filler), 3.98 ether);
        assertEq(whype.balanceOf(treasury), 0.01 ether);
        assertEq(whype.balanceOf(kemi), 0.01 ether);
        assertEq(whype.balanceOf(address(desk)), 0);
        assertEq(uint8(desk.order(id).status), uint8(FillDesk.Status.FILLED));
    }

    function test_buyWithUsdc() public {
        BasketVault v = kemiBasket();
        approveFiller();
        vm.prank(tolu);
        uint256 id = desk.openBuy(address(v), address(usdc), 50e6, 0);
        vm.prank(filler);
        desk.fillBuy(id, 4.96e18);
        assertEq(v.balanceOf(tolu), 4.96e18);
        assertEq(usdc.balanceOf(filler), 49.75e6);
    }

    function test_fillerCannotUnderDeliver() public {
        BasketVault v = kemiBasket();
        approveFiller();
        vm.prank(tolu);
        uint256 id = desk.openBuyWithHype{value: 4 ether}(address(v), 0);
        vm.prank(filler);
        vm.expectRevert();
        desk.fillBuy(id, 9.9e18); // $99.00 < $99.0025
    }

    function test_respectsMinShares() public {
        BasketVault v = kemiBasket();
        approveFiller();
        vm.prank(tolu);
        uint256 id = desk.openBuyWithHype{value: 4 ether}(address(v), 9.95e18);
        vm.prank(filler);
        vm.expectRevert(abi.encodeWithSelector(FillDesk.TooFewShares.selector, uint256(9.92e18), uint256(9.95e18)));
        desk.fillBuy(id, 9.92e18);
    }

    function test_cancelGivesHypeBack() public {
        BasketVault v = kemiBasket();
        vm.prank(tolu);
        uint256 id = desk.openBuyWithHype{value: 4 ether}(address(v), 0);
        uint256 before = tolu.balance;
        vm.prank(ada);
        vm.expectRevert(abi.encodeWithSelector(FillDesk.NotOwner.selector, id));
        desk.cancel(id);
        vm.prank(tolu);
        desk.cancel(id);
        assertEq(tolu.balance, before + 4 ether);
        approveFiller();
        vm.prank(filler);
        vm.expectRevert(abi.encodeWithSelector(FillDesk.NotOpen.selector, id));
        desk.fillBuy(id, 9.92e18);
    }

    function test_onlyFillers_onlyOnce() public {
        BasketVault v = kemiBasket();
        approveFiller();
        vm.prank(tolu);
        uint256 id = desk.openBuyWithHype{value: 4 ether}(address(v), 0);
        vm.prank(tolu);
        vm.expectRevert(FillDesk.NotFiller.selector);
        desk.fillBuy(id, 9.92e18);
        vm.prank(filler);
        desk.fillBuy(id, 9.92e18);
        vm.prank(filler);
        vm.expectRevert(abi.encodeWithSelector(FillDesk.NotOpen.selector, id));
        desk.fillBuy(id, 9.92e18);
    }

    function test_openChecks() public {
        BasketVault v = kemiBasket();
        vm.startPrank(tolu);
        vm.expectRevert(abi.encodeWithSelector(FillDesk.NotBasket.selector, address(nvda)));
        desk.openBuyWithHype{value: 4 ether}(address(nvda), 0);
        vm.expectRevert(abi.encodeWithSelector(FillDesk.BadPayToken.selector, address(nvda)));
        desk.openBuy(address(v), address(nvda), 1e18, 0);
        vm.expectRevert();
        desk.openBuyWithHype{value: 0.01 ether}(address(v), 0); // $0.25
        vm.stopPrank();
        prices.setBad(address(whype), true);
        vm.prank(tolu);
        vm.expectRevert(abi.encodeWithSelector(FillDesk.NoPrice.selector, address(whype)));
        desk.openBuyWithHype{value: 4 ether}(address(v), 0);
    }

    // ------------------------------------------------------------------ seeds
    function test_seedWithUsdc() public {
        approveFiller();
        BasketFactory.NewBasket memory p = params(0);
        vm.prank(ada);
        uint256 id = desk.openSeed(p, address(usdc), 100e6);
        // net $99; deliver $99 of stock at the declared weights
        uint256[] memory seed = params(99e18).seedAmounts;
        vm.prank(filler);
        address basket = desk.fillSeed(id, seed);
        BasketVault v = BasketVault(basket);
        assertEq(v.creator(), ada);
        assertGt(v.balanceOf(ada), 9.8e18);
        assertEq(usdc.balanceOf(filler), 99e6);
        assertEq(usdc.balanceOf(treasury), 0.5e6);
        assertEq(desk.order(id).basket, basket);
    }

    function test_seedWithHype() public {
        approveFiller();
        BasketFactory.NewBasket memory p = params(0);
        vm.prank(ada);
        uint256 id = desk.openSeedWithHype{value: 4 ether}(p);
        uint256[] memory seed = params(99e18).seedAmounts;
        vm.prank(filler);
        address basket = desk.fillSeed(id, seed);
        assertEq(BasketVault(basket).creator(), ada);
        assertEq(whype.balanceOf(filler), 3.96 ether);
        assertEq(whype.balanceOf(ada), 0.02 ether); // half the seed fee, back as WHYPE
    }

    function test_seedMustCoverTheTarget() public {
        BasketFactory.NewBasket memory p = params(0);
        vm.prank(ada);
        vm.expectRevert();
        desk.openSeed(p, address(usdc), 20e6); // target is $40
    }

    function test_seedRulesCheckedAtOpen() public {
        BasketFactory.NewBasket memory p = params(0);
        p.mode = BasketVault.Mode.REBALANCER;
        vm.prank(ada);
        vm.expectRevert(BasketFactory.ModeNotLive.selector);
        desk.openSeed(p, address(usdc), 100e6);
    }

    function test_seedFillerCannotUnderDeliver() public {
        approveFiller();
        BasketFactory.NewBasket memory p = params(0);
        vm.prank(ada);
        uint256 id = desk.openSeed(p, address(usdc), 100e6);
        uint256[] memory seed = params(97e18).seedAmounts;
        vm.prank(filler);
        vm.expectRevert();
        desk.fillSeed(id, seed);
    }

    function test_discountCapped() public {
        vm.expectRevert(abi.encodeWithSelector(FillDesk.DiscountTooHigh.selector, uint16(101)));
        desk.setFillDiscountBps(101);
    }
}
