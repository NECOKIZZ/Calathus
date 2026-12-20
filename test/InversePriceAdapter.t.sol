// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {InverseToken} from "../contracts/InverseToken.sol";
import {InversePriceAdapter} from "../contracts/InversePriceAdapter.sol";
import {BasketFactory} from "../contracts/BasketFactory.sol";
import {BasketVault} from "../contracts/BasketVault.sol";
import {IPriceAdapter} from "../contracts/interfaces/IPriceAdapter.sol";
import {MockHyperCore} from "../contracts/mocks/MockHyperCore.sol";
import {MockStock} from "../contracts/mocks/MockStock.sol";
import {MockPriceAdapter} from "../contracts/mocks/MockPriceAdapter.sol";

/// The 19 Dec sim found nothing priced i tokens: a basket or shared seed holding one
/// reverted NoPrice at creation. InversePriceAdapter prices them at NAV per share, and
/// only while the token says that NAV can be trusted.
contract InversePriceAdapterTest is Test {
    MockStock usdc;
    MockHyperCore core;
    InverseToken token;
    MockPriceAdapter stocks;
    InversePriceAdapter prices;
    MockStock nvda;

    address alice = makeAddr("alice");
    address agent = makeAddr("agent");
    address treasury = makeAddr("treasury");
    uint256 constant USD = 1e6;
    uint32 constant DEX = 1;

    function setUp() public {
        vm.warp(1_800_000_000);
        usdc = new MockStock("USD Coin", "USDC", 6);
        core = new MockHyperCore(address(usdc), DEX);
        token = new InverseToken(
            "Inverse NVIDIA", "iNVDA", address(usdc), treasury, address(core), address(core), address(core), 7, DEX,
            address(this)
        );
        core.setAccount(address(token));
        core.setExists(true);
        token.setAgent(0, agent);
        usdc.mint(alice, 1_000_000 * USD);
        vm.prank(alice);
        usdc.approve(address(token), type(uint256).max);

        stocks = new MockPriceAdapter();
        nvda = new MockStock("NVIDIA", "NVDAB", 18);
        stocks.set(address(nvda), 200e18);
        prices = new InversePriceAdapter(address(this), stocks);
        prices.setInverse(address(token), true);
    }

    function settle() internal {
        vm.warp(block.timestamp + 6);
        core.advance(21);
    }

    function seedAndHedge() internal {
        vm.prank(alice);
        token.commitSeed(1000 * USD);
        token.executeSeed();
        vm.startPrank(agent);
        token.bridgeToCore(891 * USD);
        vm.stopPrank();
        settle();
        vm.prank(agent);
        token.moveToPerp(891 * USD);
        settle();
        int256 nav = int256(token.totalAssetsUsd());
        vm.prank(agent);
        core.agentTradeUsd(-nav);
        core.advance(1);
    }

    function test_stocks_go_to_the_fallback() public view {
        (uint256 px, bool ok) = prices.priceOf(address(nvda));
        assertEq(px, 200e18);
        assertTrue(ok);
        (, ok) = prices.priceOf(address(0xBEEF));
        assertFalse(ok);
    }

    function test_unseeded_token_has_no_price() public view {
        (, bool ok) = prices.priceOf(address(token));
        assertFalse(ok);
    }

    function test_price_is_nav_per_share() public {
        seedAndHedge();
        (uint256 px, bool ok) = prices.priceOf(address(token));
        assertTrue(ok);
        assertEq(px, token.navPerShare());
        core.setPrices(110e18, 110e18); // stock +10%
        (px, ok) = prices.priceOf(address(token));
        assertTrue(ok);
        assertApproxEqRel(px, 0.9e18, 2e15, "token -10%");
    }

    function test_no_price_while_money_moves_or_a_bridge_is_in_flight() public {
        seedAndHedge();
        vm.prank(agent);
        token.moveToSpot(10 * USD);
        (, bool ok) = prices.priceOf(address(token));
        assertFalse(ok, "inside the freeze");
        settle();
        (, ok) = prices.priceOf(address(token));
        assertTrue(ok);
        core.setHoldTransfers(true);
        vm.prank(agent);
        token.bridgeToEvm(10 * USD);
        settle();
        settle();
        (, ok) = prices.priceOf(address(token));
        assertFalse(ok, "slow bridge still in flight");
        core.setHoldTransfers(false);
        core.advance(1);
        (, ok) = prices.priceOf(address(token));
        assertTrue(ok);
    }

    function test_no_price_on_a_stale_core_read() public {
        seedAndHedge();
        vm.warp(block.timestamp + 301);
        (, bool ok) = prices.priceOf(address(token));
        assertFalse(ok);
    }

    function test_reader_down_gives_no_price_and_no_revert() public {
        seedAndHedge();
        core.setBroken(true);
        (, bool ok) = prices.priceOf(address(token));
        assertFalse(ok);
    }

    function test_only_owner_registers_tokens() public {
        vm.prank(alice);
        vm.expectRevert();
        prices.setInverse(address(nvda), true);
    }

    /// End to end: a basket holding an i token and a stock can now be created.
    function test_basket_with_an_i_token_can_be_created() public {
        seedAndHedge();
        BasketFactory factory = new BasketFactory(address(this), IPriceAdapter(address(prices)));
        factory.setHypePriceUsd18(40e18);
        MockStock msft = new MockStock("Microsoft", "MSFTB", 18);
        stocks.set(address(msft), 500e18);
        factory.setToken(address(nvda), BasketFactory.Kind.STOCK, true);
        factory.setToken(address(msft), BasketFactory.Kind.STOCK, true);
        factory.setToken(address(token), BasketFactory.Kind.INVERSE, true);
        nvda.mint(alice, 1000e18);
        msft.mint(alice, 1000e18);

        address[3] memory ts = [address(nvda), address(msft), address(token)];
        for (uint256 i; i < 3; ++i) {
            for (uint256 j = i + 1; j < 3; ++j) {
                if (ts[j] < ts[i]) (ts[i], ts[j]) = (ts[j], ts[i]);
            }
        }
        BasketFactory.NewBasket memory p;
        p.name = "NVDA hedged";
        p.symbol = "NVH";
        p.thesis = "A test thesis: two stocks and an inverse token, a basket that only needs a price to exist.";
        p.tokens = new address[](3);
        p.weightsBps = new uint16[](3);
        p.seedAmounts = new uint256[](3);
        uint256 iPx = token.navPerShare();
        for (uint256 i; i < 3; ++i) {
            p.tokens[i] = ts[i];
            p.weightsBps[i] = i == 0 ? 3334 : 3333;
            uint256 px = ts[i] == address(token) ? iPx : ts[i] == address(nvda) ? 200e18 : 500e18;
            p.seedAmounts[i] = uint256(p.weightsBps[i]) * 60e18 / 10_000 * 1e18 / px;
        }
        p.mode = BasketVault.Mode.RIDER;
        vm.startPrank(alice);
        nvda.approve(address(factory), type(uint256).max);
        msft.approve(address(factory), type(uint256).max);
        token.approve(address(factory), type(uint256).max);
        vm.stopPrank();

        // Inside a freeze the i token has no price, so creation waits, as for a stale stock.
        vm.prank(agent);
        token.moveToSpot(10 * USD);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(BasketFactory.NoPrice.selector, address(token)));
        factory.createBasket(p);

        settle();
        vm.prank(alice);
        address basket = factory.createBasket(p);
        assertTrue(factory.isBasket(basket));
    }
}
