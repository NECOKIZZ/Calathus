// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {console} from "forge-std/console.sol";
import {BasketFactory} from "../../contracts/BasketFactory.sol";
import {BasketVault} from "../../contracts/BasketVault.sol";
import {ChainlinkPriceAdapter, IAggregatorV3} from "../../contracts/ChainlinkPriceAdapter.sol";

interface IRhStock {
    function balanceOf(address) external view returns (uint256);
    function approve(address, uint256) external returns (bool);
    function transfer(address, uint256) external returns (bool);
    function decimals() external view returns (uint8);
    function uiMultiplier() external view returns (uint256);
    function oraclePaused() external view returns (bool);
    function paused() external view returns (bool);
    function ACCESS_CONTROLLED_REGISTRY() external view returns (address);
}

/// The basket on REAL Robinhood Stock Tokens, priced by their REAL Chainlink feeds, on a fork of
/// Robinhood Chain mainnet (chain 4663). Run with: FORK=true npx hardhat test solidity test/fork/RobinhoodStocks.fork.t.sol
contract RobinhoodStocksForkTest is Test {
    // Robinhood's asset registry + Chainlink's Robinhood directory (via NECOKIZZ/kickoffstocks), ascending
    address constant SPY = 0x117cc2133c37B721F49dE2A7a74833232B3B4C0C;
    address constant TSLA = 0x322F0929c4625eD5bAd873c95208D54E1c003b2d;
    address constant AAPL = 0xaF3D76f1834A1d425780943C99Ea8A608f8a93f9;
    address constant NVDA = 0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC;
    address constant SPY_FEED = 0x319724394D3A0e3669269846abE664Cd621f9f6A;
    address constant TSLA_FEED = 0x4A1166a659A55625345e9515b32adECea5547C38;
    address constant AAPL_FEED = 0x6B22A786bAa607d76728168703a39Ea9C99f2cD0;
    address constant NVDA_FEED = 0x379EC4f7C378F34a1B47E4F3cbeBCbAC3E8E9F15;

    bool forked;
    BasketFactory factory;
    ChainlinkPriceAdapter prices;
    BasketVault v;
    address kemi = makeAddr("kemi");
    address tolu = makeAddr("tolu");
    address[] toks;
    address[] feeds;

    function setUp() public {
        if (!vm.envOr("FORK", false)) return;
        vm.createSelectFork("robinhood");
        forked = true;
        prices = new ChainlinkPriceAdapter(address(this));
        factory = new BasketFactory(address(this), prices);
        factory.setHypePriceUsd18(66.47e18);
        toks = [SPY, TSLA, AAPL, NVDA];
        feeds = [SPY_FEED, TSLA_FEED, AAPL_FEED, NVDA_FEED];
        for (uint256 i; i < 4; ++i) {
            // 4 days covers a weekend plus a holiday; the token's own oraclePaused() is the pause flag
            prices.setFeed(toks[i], IAggregatorV3(feeds[i]), 4 days, toks[i], abi.encodeWithSignature("oraclePaused()"));
            factory.setToken(toks[i], i == 0 ? BasketFactory.Kind.FUND : BasketFactory.Kind.STOCK, true);
            (uint256 px, bool ok) = prices.priceOf(toks[i]);
            (,,, uint256 updatedAt,) = IAggregatorV3(feeds[i]).latestRoundData();
            console.log("token", toks[i]);
            console.log("  feed price (USD, 18 dec)", px);
            console.log("  usable", ok ? 1 : 0);
            console.log("  feed age (s)", block.timestamp - updatedAt);
            console.log("  uiMultiplier", IRhStock(toks[i]).uiMultiplier());
            console.log("  decimals", IRhStock(toks[i]).decimals());
            deal(toks[i], kemi, 10e18);
            deal(toks[i], tolu, 10e18);
            vm.prank(kemi);
            IRhStock(toks[i]).approve(address(factory), type(uint256).max);
        }
        console.log("access registry", IRhStock(NVDA).ACCESS_CONTROLLED_REGISTRY());
    }

    function newBasket() internal returns (BasketVault vault) {
        BasketFactory.NewBasket memory p;
        p.name = "Core Four";
        p.symbol = "CORE4";

        p.thesis = "A test thesis: these stocks belong together for reasons this test does not need to argue.";
        p.tokens = toks;
        p.weightsBps = new uint16[](4);
        (p.weightsBps[0], p.weightsBps[1], p.weightsBps[2], p.weightsBps[3]) = (4000, 2000, 2000, 2000);
        p.seedAmounts = new uint256[](4);
        for (uint256 i; i < 4; ++i) {
            (uint256 px,) = prices.priceOf(toks[i]);
            p.seedAmounts[i] = uint256(100e18) * p.weightsBps[i] / 10_000 * 1e18 / px; // $100 seed at live prices
        }
        p.mode = BasketVault.Mode.RIDER;
        vm.prank(kemi);
        vault = BasketVault(factory.createBasket(p));
        vm.startPrank(tolu);
        for (uint256 i; i < 4; ++i) IRhStock(toks[i]).approve(address(vault), type(uint256).max);
        vm.stopPrank();
    }

    function maxes() internal pure returns (uint256[] memory a) {
        a = new uint256[](4);
        for (uint256 i; i < 4; ++i) a[i] = type(uint256).max;
    }

    function test_real_feeds_are_live() public view {
        if (!forked) return;
        for (uint256 i; i < 4; ++i) {
            (uint256 px, bool ok) = prices.priceOf(toks[i]);
            assertGt(px, 1e18, "a real price");
            assertTrue(ok, "fresh (within 4 days) and not oraclePaused");
            assertFalse(IRhStock(toks[i]).oraclePaused());
        }
    }

    function test_real_basket_priced_by_chainlink_mint_and_redeem() public {
        if (!forked) return;
        v = newBasket();
        assertApproxEqRel(v.totalSupply(), 10e18, 1e15, "$100 at Chainlink prices -> 10 shares");
        for (uint256 i; i < 4; ++i) assertEq(IRhStock(toks[i]).balanceOf(address(v)), v.held(toks[i]));
        vm.prank(tolu);
        uint256[] memory paid = v.mint(3e18, tolu, maxes());
        vm.prank(tolu);
        uint256[] memory got = v.redeem(3e18, tolu, new uint256[](4));
        for (uint256 i; i < 4; ++i) {
            assertLe(got[i], paid[i]);
            assertGe(got[i] + 2, paid[i]);
        }
    }

    function test_oracle_pause_blocks_new_baskets_only() public {
        if (!forked) return;
        v = newBasket();
        // a corporate action: the token's oraclePaused() flag goes up
        vm.mockCall(NVDA, abi.encodeWithSignature("oraclePaused()"), abi.encode(true));
        (, bool ok) = prices.priceOf(NVDA);
        assertFalse(ok, "price not usable during a corporate action");
        vm.prank(tolu);
        v.mint(1e18, tolu, maxes()); // the basket itself never reads a price
        vm.prank(tolu);
        v.redeem(1e18, tolu, new uint256[](4));
    }

    /// Robinhood Stock Tokens have adminBurn: the issuer can take tokens out of any address. Simulated
    /// here by lowering the vault's real balance; the loss is shared and redemptions keep working.
    function test_issuer_burn_from_vault_is_shared() public {
        if (!forked) return;
        v = newBasket();
        vm.prank(tolu);
        v.mint(10e18, tolu, maxes());
        uint256 h = v.held(TSLA);
        deal(TSLA, address(v), h / 2);
        uint256 shares = v.balanceOf(tolu);
        vm.prank(tolu);
        uint256[] memory got = v.redeem(shares, tolu, new uint256[](4));
        assertApproxEqRel(got[1], (h / 2) * shares / (shares + v.totalSupply()), 1e15, "half the TSLA, pro rata");
        assertEq(v.owed(tolu, TSLA), 0);
        assertGe(IRhStock(TSLA).balanceOf(address(v)), v.held(TSLA));
    }
}
