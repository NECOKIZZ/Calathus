// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {BasketFactory} from "../contracts/BasketFactory.sol";
import {BasketVault} from "../contracts/BasketVault.sol";
import {MockStock} from "../contracts/mocks/MockStock.sol";
import {MockPriceAdapter} from "../contracts/mocks/MockPriceAdapter.sol";

/// Audit 23 Dec, finding 8: basket creation reads HYPE's price from the factory's price adapter, so it
/// keeps working without an owner key posting a price every day.
contract HypePriceTest is Test {
    BasketFactory factory;
    MockPriceAdapter prices;
    MockStock nvda;
    MockStock msft;
    address whype = makeAddr("whype");
    address kemi = makeAddr("kemi");

    function setUp() public {
        vm.warp(1_800_000_000);
        prices = new MockPriceAdapter();
        factory = new BasketFactory(address(this), prices);
        prices.set(whype, 30e18); // HYPE $30 at the adapter
        nvda = stock("NVIDIA", "NVDA", 200e18);
        msft = stock("Microsoft", "MSFT", 500e18);
    }

    function stock(string memory n, string memory s, uint256 px) internal returns (MockStock t) {
        t = new MockStock(n, s, 18);
        prices.set(address(t), px);
        factory.setToken(address(t), BasketFactory.Kind.STOCK, true);
        t.mint(kemi, 1_000_000e18);
        vm.prank(kemi);
        t.approve(address(factory), type(uint256).max);
    }

    function params(uint256 usd) internal view returns (BasketFactory.NewBasket memory p) {
        (address a, address b) = address(nvda) < address(msft) ? (address(nvda), address(msft)) : (address(msft), address(nvda));
        p.name = "Two";
        p.symbol = "TWO";
        p.thesis = "A test thesis: these stocks belong together for reasons this test does not need to argue.";
        p.tokens = new address[](2);
        p.weightsBps = new uint16[](2);
        p.seedAmounts = new uint256[](2);
        (p.tokens[0], p.tokens[1]) = (a, b);
        (p.weightsBps[0], p.weightsBps[1]) = (5000, 5000);
        for (uint256 i; i < 2; ++i) p.seedAmounts[i] = usd * 5000 / 10_000 * 1e18 / prices.price(p.tokens[i]);
    }

    function test_create_reads_hype_from_the_adapter_with_no_owner_price() public {
        // no owner price at all: refused
        BasketFactory.NewBasket memory p = params(100e18);
        vm.prank(kemi);
        vm.expectRevert(BasketFactory.HypePriceStale.selector);
        factory.createBasket(p);
        factory.setHypeToken(whype);
        (uint256 px, bool ok) = factory.hypePrice();
        assertEq(px, 30e18);
        assertTrue(ok);
        // and still works a day and more later, with nobody posting anything
        skip(25 hours);
        vm.prank(kemi);
        address b = factory.createBasket(p);
        assertTrue(factory.isBasket(b));
    }

    function test_seed_target_follows_the_adapter() public {
        factory.setHypeToken(whype);
        address[] memory none = new address[](0);
        uint16[] memory w = new uint16[](2);
        (w[0], w[1]) = (5000, 5000);
        assertEq(factory.seedTargetFor(none, w), 30e18, "1 HYPE at the adapter's $30, above $12 / 50%");
        prices.set(whype, 50e18);
        assertEq(factory.seedTargetFor(none, w), 50e18);
    }

    function test_owner_price_is_the_fallback_only_while_fresh() public {
        factory.setHypeToken(whype);
        prices.setBad(whype, true); // the adapter has no usable HYPE price
        factory.setHypePriceUsd18(25e18);
        (uint256 px, bool ok) = factory.hypePrice();
        assertEq(px, 25e18);
        assertTrue(ok);
        skip(1 days + 1);
        (, ok) = factory.hypePrice();
        assertFalse(ok, "a stale owner price is not used");
        BasketFactory.NewBasket memory p = params(100e18);
        vm.prank(kemi);
        vm.expectRevert(BasketFactory.HypePriceStale.selector);
        factory.createBasket(p);
    }

    function test_only_the_owner_sets_the_hype_token() public {
        vm.prank(kemi);
        vm.expectRevert();
        factory.setHypeToken(whype);
    }
}
