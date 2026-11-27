// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {ChainlinkPriceAdapter, IAggregatorV3} from "../contracts/ChainlinkPriceAdapter.sol";
import {MockAggregator, MockFlag} from "../contracts/mocks/MockAggregator.sol";

contract ChainlinkPriceAdapterTest is Test {
    ChainlinkPriceAdapter a;
    MockAggregator feed;
    MockFlag flag;
    address token = address(0x5);

    function setUp() public {
        vm.warp(1_800_000_000);
        a = new ChainlinkPriceAdapter(address(this));
        feed = new MockAggregator();
        flag = new MockFlag();
        feed.set(15_448_401_715, block.timestamp - 60); // $154.48401715, 8 decimals
        a.setFeed(token, IAggregatorV3(address(feed)), 4 days, address(0), "");
    }

    function test_scales_8_decimals_to_18() public view {
        (uint256 px, bool ok) = a.priceOf(token);
        assertEq(px, 154.48401715e18);
        assertTrue(ok);
    }

    function test_stale_after_max_age() public {
        feed.set(15_448_401_715, block.timestamp - 4 days - 1);
        (, bool ok) = a.priceOf(token);
        assertFalse(ok);
    }

    function test_unknown_token_broken_feed_bad_answer() public {
        (, bool ok) = a.priceOf(address(0x6));
        assertFalse(ok, "no feed");
        feed.setBroken(true);
        (, ok) = a.priceOf(token);
        assertFalse(ok, "feed reverts");
        feed.setBroken(false);
        feed.set(0, block.timestamp);
        (, ok) = a.priceOf(token);
        assertFalse(ok, "zero answer");
        feed.set(-1, block.timestamp);
        (, ok) = a.priceOf(token);
        assertFalse(ok, "negative answer");
        feed.set(1e8, block.timestamp + 1);
        (, ok) = a.priceOf(token);
        assertFalse(ok, "from the future");
    }

    function test_pause_flag() public {
        a.setFeed(token, IAggregatorV3(address(feed)), 4 days, address(flag), abi.encodeWithSignature("oraclePaused()"));
        (, bool ok) = a.priceOf(token);
        assertTrue(ok);
        flag.setPaused(true);
        (, ok) = a.priceOf(token);
        assertFalse(ok, "corporate action in progress");
        // a flag that can't be read counts as paused
        a.setFeed(token, IAggregatorV3(address(feed)), 4 days, address(feed), hex"deadbeef");
        (, ok) = a.priceOf(token);
        assertFalse(ok);
    }

    function test_only_owner_sets_feeds() public {
        vm.prank(address(0xBAD));
        vm.expectRevert();
        a.setFeed(token, IAggregatorV3(address(feed)), 1 days, address(0), "");
        vm.expectRevert(ChainlinkPriceAdapter.BadFeed.selector);
        a.setFeed(token, IAggregatorV3(address(0)), 1 days, address(0), "");
    }
}
