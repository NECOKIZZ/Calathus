// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {PushedHyperCoreReader} from "../contracts/hypercore/PushedHyperCoreReader.sol";
import {HyperCorePriceAdapter} from "../contracts/HyperCorePriceAdapter.sol";

contract PushedHyperCoreReaderTest is Test {
    PushedHyperCoreReader r;
    HyperCorePriceAdapter a;
    address keeper = makeAddr("keeper");
    address token = address(0xA8dD);
    uint32 constant NVDAX = 702;

    function setUp() public {
        vm.warp(1_800_000_000);
        r = new PushedHyperCoreReader(address(this), keeper);
        a = new HyperCorePriceAdapter(address(this), r);
        HyperCorePriceAdapter.Market memory m;
        m.spotIndex = NVDAX;
        m.spotPxDecimals = 6;
        m.maxSpreadBps = 100;
        m.maxAge = 300;
        a.setMarket(token, m);
    }

    function push(uint64 px, uint64 bid, uint64 ask, uint64 time) internal {
        uint32[] memory i = new uint32[](1);
        uint64[] memory p = new uint64[](1);
        uint64[] memory b = new uint64[](1);
        uint64[] memory k = new uint64[](1);
        (i[0], p[0], b[0], k[0]) = (NVDAX, px, bid, ask);
        vm.prank(keeper);
        r.push(i, p, b, k, time);
    }

    function test_pushed_snapshot_prices_a_token() public {
        push(150_918_576, 150_900_000, 151_000_000, uint64(block.timestamp - 10));
        (uint256 px, bool ok) = a.priceOf(token);
        assertEq(px, 150.918576e18);
        assertTrue(ok);
    }

    function test_no_snapshot_means_no_price() public view {
        (uint256 px, bool ok) = a.priceOf(token);
        assertEq(px, 0);
        assertFalse(ok);
    }

    function test_goes_stale() public {
        push(150_918_576, 150_900_000, 151_000_000, uint64(block.timestamp));
        vm.warp(block.timestamp + 301);
        (, bool ok) = a.priceOf(token);
        assertFalse(ok);
    }

    function test_only_keeper_and_sane_snapshots() public {
        uint32[] memory i = new uint32[](1);
        uint64[] memory p = new uint64[](1);
        vm.expectRevert(PushedHyperCoreReader.NotKeeper.selector);
        r.push(i, p, p, p, uint64(block.timestamp));

        vm.expectRevert(abi.encodeWithSelector(PushedHyperCoreReader.BadSnapshot.selector, NVDAX));
        push(150e6, 151e6, 150e6, uint64(block.timestamp)); // crossed
        vm.expectRevert(abi.encodeWithSelector(PushedHyperCoreReader.BadSnapshot.selector, 0));
        push(150e6, 150e6, 151e6, uint64(block.timestamp + 60)); // from the future
    }

    function test_older_snapshot_is_skipped() public {
        push(150e6, 150e6, 151e6, uint64(block.timestamp));
        push(99e6, 99e6, 100e6, uint64(block.timestamp - 1));
        (uint64 px,) = r.spotPx(NVDAX);
        assertEq(px, 150e6);
    }

    function test_small_future_skew_is_clamped() public {
        push(150e6, 150e6, 150_100_000, uint64(block.timestamp + 3));
        (, bool ok) = a.priceOf(token);
        assertTrue(ok, "a keeper clock a few seconds ahead still prices");
    }

    function test_owner_swaps_keeper_and_reader() public {
        address k2 = makeAddr("k2");
        vm.prank(address(0xBAD));
        vm.expectRevert();
        r.setKeeper(k2);
        r.setKeeper(k2);
        assertEq(r.keeper(), k2);
    }
}
