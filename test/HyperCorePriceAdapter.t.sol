// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {HyperCorePriceAdapter} from "../contracts/HyperCorePriceAdapter.sol";
import {IHyperCoreReader} from "../contracts/interfaces/IHyperCoreReader.sol";
import {MockHyperCoreReader} from "../contracts/mocks/MockHyperCoreReader.sol";
import {MockStock} from "../contracts/mocks/MockStock.sol";
import {BasketFactory} from "../contracts/BasketFactory.sol";
import {BasketVault} from "../contracts/BasketVault.sol";

/// Prices for Elysium baskets from HyperCore: real numbers from HyperEVM mainnet (27 Nov) as fixtures.
/// NVDAX/USDC is spot pair 702 (szDecimals 2, so prices have 6 decimals): spot $150.918576, best bid
/// $150.918576, best ask $151.038576. xyz:NVDA is builder perp asset 110002.
contract HyperCorePriceAdapterTest is Test {
    HyperCorePriceAdapter a;
    MockHyperCoreReader r;
    address nvdax = address(0xA8dD);
    uint32 constant NVDAX = 702;
    uint32 constant XYZ_NVDA = 110_002;

    function market(bool withRef) internal pure returns (HyperCorePriceAdapter.Market memory m) {
        m.spotIndex = NVDAX;
        m.spotPxDecimals = 6;
        m.maxSpreadBps = 100; // 1%
        m.maxAge = 60;
        if (withRef) {
            m.hasRef = true;
            m.refAsset = XYZ_NVDA;
            m.refPxDecimals = 4; // 6 - szDecimals 2
            m.maxDeviationBps = 200; // 2%
        }
    }

    function setUp() public {
        vm.warp(1_800_000_000);
        r = new MockHyperCoreReader();
        a = new HyperCorePriceAdapter(address(this), r);
        r.setSpot(NVDAX, 150_918_576, 150_918_576, 151_038_576, uint64(block.timestamp));
        r.setOracle(XYZ_NVDA, 1_509_500, uint64(block.timestamp)); // $150.95
        a.setMarket(nvdax, market(true));
    }

    function test_live_numbers_scale_to_18_decimals() public view {
        (uint256 px, bool ok) = a.priceOf(nvdax);
        assertEq(px, 150.918576e18);
        assertTrue(ok);
    }

    function test_unknown_token() public view {
        (uint256 px, bool ok) = a.priceOf(address(0xBEEF));
        assertEq(px, 0);
        assertFalse(ok);
    }

    function test_stale_reads_fail() public {
        r.setSpot(NVDAX, 150_918_576, 150_918_576, 151_038_576, uint64(block.timestamp - 61));
        (uint256 px, bool ok) = a.priceOf(nvdax);
        assertEq(px, 150.918576e18, "still reports the price");
        assertFalse(ok, "but older than maxAge");
        r.setSpot(NVDAX, 150_918_576, 150_918_576, 151_038_576, uint64(block.timestamp + 5));
        (, ok) = a.priceOf(nvdax);
        assertFalse(ok, "a time in the future is rejected too");
    }

    function test_wide_or_one_sided_book_fails() public {
        // 2% spread: wider than the 1% allowed
        r.setSpot(NVDAX, 150_000_000, 148_500_000, 151_500_000, uint64(block.timestamp));
        a.setMarket(nvdax, market(false));
        (, bool ok) = a.priceOf(nvdax);
        assertFalse(ok, "spread too wide");
        r.setSpot(NVDAX, 150_000_000, 0, 151_000_000, uint64(block.timestamp));
        (, ok) = a.priceOf(nvdax);
        assertFalse(ok, "no bids");
        r.setSpot(NVDAX, 150_000_000, 151_000_000, 150_000_000, uint64(block.timestamp));
        (, ok) = a.priceOf(nvdax);
        assertFalse(ok, "crossed book");
        // a tight book, but a price nowhere near it (seen live: a mislabelled $0.0001 next to a $150 book)
        r.setSpot(NVDAX, 10_000, 150_900_000, 151_000_000, uint64(block.timestamp));
        (, ok) = a.priceOf(nvdax);
        assertFalse(ok, "price away from the book");
        r.setSpot(NVDAX, 152_700_000, 150_900_000, 151_000_000, uint64(block.timestamp));
        (, ok) = a.priceOf(nvdax);
        assertFalse(ok, "1.1% above the mid");
    }

    function test_spot_must_agree_with_the_reference() public {
        r.setOracle(XYZ_NVDA, 1_470_000, uint64(block.timestamp)); // $147.00: spot is 2.67% above
        (, bool ok) = a.priceOf(nvdax);
        assertFalse(ok, "pushed away from the perp oracle");
        r.setOracle(XYZ_NVDA, 1_485_000, uint64(block.timestamp)); // $148.50: 1.63% off, inside 2%
        (, ok) = a.priceOf(nvdax);
        assertTrue(ok);
    }

    function test_missing_reference_fails_only_when_configured() public {
        r.setOracle(XYZ_NVDA, 0, 0); // the reader can't serve the perp (as on HyperEVM)
        (, bool ok) = a.priceOf(nvdax);
        assertFalse(ok, "reference configured but unreadable");
        a.setMarket(nvdax, market(false));
        (, ok) = a.priceOf(nvdax);
        assertTrue(ok, "no reference configured: spread and freshness decide");
    }

    function test_reader_down_means_no_price() public {
        r.setBroken(true);
        (uint256 px, bool ok) = a.priceOf(nvdax);
        assertEq(px, 0);
        assertFalse(ok);
    }

    function test_swap_reader_at_the_upgrade() public {
        MockHyperCoreReader elysium = new MockHyperCoreReader();
        elysium.setSpot(NVDAX, 151_000_000, 150_990_000, 151_010_000, uint64(block.timestamp));
        elysium.setOracle(XYZ_NVDA, 1_510_000, uint64(block.timestamp));
        a.setReader(IHyperCoreReader(address(elysium)));
        (uint256 px, bool ok) = a.priceOf(nvdax);
        assertEq(px, 151e18);
        assertTrue(ok);
    }

    function test_only_owner_and_sane_limits() public {
        vm.prank(address(0xBAD));
        vm.expectRevert();
        a.setMarket(nvdax, market(true));
        HyperCorePriceAdapter.Market memory m = market(false);
        m.maxSpreadBps = 501;
        vm.expectRevert(HyperCorePriceAdapter.BadMarket.selector);
        a.setMarket(nvdax, m);
        m = market(true);
        m.maxDeviationBps = 1001;
        vm.expectRevert(HyperCorePriceAdapter.BadMarket.selector);
        a.setMarket(nvdax, m);
        a.removeMarket(nvdax);
        (, bool ok) = a.priceOf(nvdax);
        assertFalse(ok);
    }

    /// The whole Elysium path with mock tokens: a basket of three Hyperliquid stocks is created,
    /// its $100 seed checked against HyperCore prices, then minted and redeemed.
    function test_factory_creates_a_basket_on_hypercore_prices() public {
        BasketFactory f = new BasketFactory(address(this), a);
        f.setHypePriceUsd18(66.47e18);
        MockStock[3] memory ts;
        uint32[3] memory idx = [uint32(702), 703, 704];
        uint64[3] memory pxs = [uint64(150_918_576), 733_830_000, 640_000_000]; // NVDAX, SPYX, QQQX
        address kemi = makeAddr("kemi");
        for (uint256 i; i < 3; ++i) {
            ts[i] = new MockStock("wrapped xStock", "wX", 18);
            r.setSpot(idx[i], pxs[i], pxs[i], pxs[i] + pxs[i] / 1000, uint64(block.timestamp));
            HyperCorePriceAdapter.Market memory m = market(false);
            m.spotIndex = idx[i];
            a.setMarket(address(ts[i]), m);
            f.setToken(address(ts[i]), i == 0 ? BasketFactory.Kind.STOCK : BasketFactory.Kind.FUND, true);
            ts[i].mint(kemi, 1_000e18);
            vm.prank(kemi);
            ts[i].approve(address(f), type(uint256).max);
        }
        // tokens sorted ascending for the factory
        for (uint256 i; i < 3; ++i) {
            for (uint256 j = i + 1; j < 3; ++j) {
                if (address(ts[j]) < address(ts[i])) (ts[i], ts[j], pxs[i], pxs[j]) = (ts[j], ts[i], pxs[j], pxs[i]);
            }
        }
        BasketFactory.NewBasket memory p;
        p.name = "Hyper Core";
        p.symbol = "HCORE";

        p.thesis = "A test thesis: these stocks belong together for reasons this test does not need to argue.";
        p.tokens = new address[](3);
        p.weightsBps = new uint16[](3);
        p.seedAmounts = new uint256[](3);
        uint16[3] memory ws = [uint16(3400), 3300, 3300];
        for (uint256 i; i < 3; ++i) {
            p.tokens[i] = address(ts[i]);
            p.weightsBps[i] = ws[i];
            p.seedAmounts[i] = uint256(100e18) * ws[i] / 10_000 * 1e6 / pxs[i]; // $100 at HyperCore prices
        }
        p.mode = BasketVault.Mode.RIDER;
        vm.prank(kemi);
        BasketVault v = BasketVault(f.createBasket(p));
        assertApproxEqRel(v.totalSupply(), 10e18, 1e15, "$100 seed -> 10 shares at $10");

        // the price going stale afterwards never touches the basket: mint and redeem still work
        vm.warp(block.timestamp + 1 days);
        uint256[] memory maxes = new uint256[](3);
        for (uint256 i; i < 3; ++i) {
            maxes[i] = type(uint256).max;
            vm.prank(kemi);
            ts[i].approve(address(v), type(uint256).max);
        }
        vm.startPrank(kemi);
        v.mint(2e18, kemi, maxes);
        v.redeem(2e18, kemi, new uint256[](3));
        vm.stopPrank();
    }
}
