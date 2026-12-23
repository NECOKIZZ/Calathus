// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {console} from "forge-std/console.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {BasketFactory} from "../../contracts/BasketFactory.sol";
import {BasketVault} from "../../contracts/BasketVault.sol";
import {ChainlinkPriceAdapter, IAggregatorV3} from "../../contracts/ChainlinkPriceAdapter.sol";
import {ZapRouter, IPoolManager} from "../../contracts/ZapRouter.sol";
import {MockArbSys} from "../../contracts/mocks/MockArbSys.sol";

/// Zaps with REAL USDG through the REAL USDG pools on a fork of Robinhood Chain mainnet: a basket of
/// SPY, QQQ, NVDA and TSLA (Robinhood Stock Tokens, Chainlink prices), bought and sold with dollars.
/// FORK=true npx hardhat test solidity test/fork/RobinhoodZap.fork.t.sol
contract RobinhoodZapForkTest is Test {
    address constant USDG = 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168;
    address[4] TOK = [
        0x117cc2133c37B721F49dE2A7a74833232B3B4C0C, // SPY
        0xD5f3879160bc7c32ebb4dC785F8a4F505888de68, // QQQ
        0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC, // NVDA
        0x322F0929c4625eD5bAd873c95208D54E1c003b2d //  TSLA
    ];
    address[4] FEED = [
        0x319724394D3A0e3669269846abE664Cd621f9f6A,
        0x80901d846d5D7B030F26B480776EE3b29374C2ae,
        0x379EC4f7C378F34a1B47E4F3cbeBCbAC3E8E9F15,
        0x4A1166a659A55625345e9515b32adECea5547C38
    ];
    address[4] POOL = [
        address(0), //                               SPY/USDG: Uniswap v4 (fee 0.30%, tick spacing 60, no hooks), $1.8M
        0xD60A5d14dB690B7Afad71F76B108071D7175597d, // QQQ/USDG, Uniswap v3
        0xd4EB21209C4D6093f80B5b84f5C45cc093EA14a3, // NVDA/USDG, Uniswap v3 0.05%
        0xf4ACdAEEB7022862A763C9B1B885e11191c889E3 //  TSLA/USDG, Uniswap v3
    ];
    uint16[4] W = [3000, 2000, 3000, 2000];

    bool forked;
    ChainlinkPriceAdapter prices;
    BasketFactory factory;
    ZapRouter zap;
    BasketVault v;
    address creator = makeAddr("creator");
    address treasury = makeAddr("treasury");
    address kemi = makeAddr("kemi");

    function setUp() public {
        if (!vm.envOr("FORK", false)) return;
        vm.createSelectFork("robinhood");
        forked = true;
        // a local fork can't run Arbitrum's precompiles; Aerodrome's pools call ArbSys.arbBlockNumber()
        vm.etch(address(0x64), address(new MockArbSys()).code);
        prices = new ChainlinkPriceAdapter(address(this));
        factory = new BasketFactory(address(this), prices);
        factory.setHypePriceUsd18(66.47e18);
        zap = new ZapRouter(address(this), IERC20(USDG), address(factory), IPoolManager(0x8366a39CC670B4001A1121B8F6A443A643e40951), treasury);
        factory.setZapper(address(zap), true);
        // tokens sorted ascending for the factory, with their feeds, pools and weights
        for (uint256 i; i < 4; ++i) {
            for (uint256 j = i + 1; j < 4; ++j) {
                if (TOK[j] < TOK[i]) {
                    (TOK[i], TOK[j]) = (TOK[j], TOK[i]);
                    (FEED[i], FEED[j]) = (FEED[j], FEED[i]);
                    (POOL[i], POOL[j]) = (POOL[j], POOL[i]);
                    (W[i], W[j]) = (W[j], W[i]);
                }
            }
        }
        BasketFactory.NewBasket memory p;
        p.name = "Core Four";
        p.symbol = "CORE4";

        p.thesis = "A test thesis: these stocks belong together for reasons this test does not need to argue.";
        p.tokens = new address[](4);
        p.weightsBps = new uint16[](4);
        p.seedAmounts = new uint256[](4);
        for (uint256 i; i < 4; ++i) {
            prices.setFeed(TOK[i], IAggregatorV3(FEED[i]), 4 days, TOK[i], abi.encodeWithSignature("oraclePaused()"));
            factory.setToken(TOK[i], BasketFactory.Kind.STOCK, true);
            ZapRouter.Route[] memory r = new ZapRouter.Route[](1);
            if (POOL[i] == address(0)) {
                r[0].v4 = true;
                r[0].fee = 3000;
                r[0].tickSpacing = 60;
            } else {
                r[0].pool = POOL[i];
            }
            zap.setRoutes(TOK[i], r);
            (uint256 px, bool ok) = prices.priceOf(TOK[i]);
            require(ok, "no price");
            deal(TOK[i], creator, 10e18);
            vm.prank(creator);
            IERC20(TOK[i]).approve(address(factory), type(uint256).max);
            p.tokens[i] = TOK[i];
            p.weightsBps[i] = W[i];
            p.seedAmounts[i] = uint256(100e18) * W[i] / 10_000 * 1e18 / px + 1;
        }
        p.creatorFeeBps = 50;
        p.mode = BasketVault.Mode.RIDER;
        vm.prank(creator);
        v = BasketVault(factory.createBasket(p));
        deal(USDG, kemi, 100_000e6);
        vm.prank(kemi);
        IERC20(USDG).approve(address(zap), type(uint256).max);
    }

    /// Each token's dollar value per share, at Chainlink prices: the app's split.
    function split() internal view returns (uint256[] memory s, uint256 navWad) {
        uint256[] memory h = v.holdings();
        s = new uint256[](4);
        for (uint256 i; i < 4; ++i) {
            (uint256 px,) = prices.priceOf(TOK[i]);
            s[i] = h[i] * px / 1e18;
            navWad += s[i];
        }
        navWad = navWad * 1e18 / v.totalSupply();
    }

    function roundTrip(uint256 usd) internal {
        (uint256[] memory s, uint256 nav) = split();
        vm.prank(kemi);
        uint16[] memory f = new uint16[](4);
        for (uint256 i; i < 4; ++i) f[i] = 10_000;
        uint256 shares = zap.zapIn(address(v), usd, s, f, 1, kemi);
        uint256 worth = shares * nav / 1e18 / 1e12; // in USDG units
        console.log("zap in  (USDG, 6dp)", usd);
        console.log("  shares (18dp)", shares);
        console.log("  worth at Chainlink NAV (USDG, 6dp)", worth);
        vm.startPrank(kemi);
        v.approve(address(zap), shares);
        uint256 out = zap.zapOut(address(v), shares, f, 1, kemi);
        vm.stopPrank();
        console.log("  zap out gives (USDG, 6dp)", out);
        assertGt(shares, 0);
        assertLt(out, usd, "a round trip never profits");
        // all-in cost of the round trip stays reasonable at these sizes (fees 0.4% + 0.5% creator + pools)
        assertGt(out, usd * 95 / 100, "round trip loses less than 5%");
        assertEq(IERC20(USDG).balanceOf(address(zap)), 0, "router keeps nothing");
    }

    function test_zap_create_with_usdg() public {
        if (!forked) return;
        BasketFactory.NewBasket memory p;
        p.name = "Made With Dollars";
        p.symbol = "MWD";

        p.thesis = "A test thesis: these stocks belong together for reasons this test does not need to argue.";
        p.tokens = new address[](3);
        p.weightsBps = new uint16[](3);
        p.seedAmounts = new uint256[](3);
        for (uint256 i; i < 3; ++i) p.tokens[i] = TOK[i];
        (p.weightsBps[0], p.weightsBps[1], p.weightsBps[2]) = (4000, 3000, 3000);
        uint16[] memory f = new uint16[](3);
        for (uint256 i; i < 3; ++i) f[i] = 10_000;
        vm.prank(kemi);
        BasketVault b = BasketVault(zap.zapCreate(p, 25e6, f, 1));
        console.log("zap create: $25 -> creator shares (18dp)", b.balanceOf(kemi));
        assertEq(b.creator(), kemi);
        assertGt(b.balanceOf(kemi), 2.4e18, "about $24.7 of seed at $10 a share");
    }

    function test_zap_10_dollars() public {
        if (!forked) return;
        roundTrip(10e6);
    }

    function test_zap_1000_dollars() public {
        if (!forked) return;
        roundTrip(1_000e6);
    }

    function test_zap_10000_dollars() public {
        if (!forked) return;
        roundTrip(10_000e6);
    }
}
