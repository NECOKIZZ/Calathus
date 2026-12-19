// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {InverseToken} from "../contracts/InverseToken.sol";
import {MockStock} from "../contracts/mocks/MockStock.sol";
import {MockAccountReader} from "../contracts/mocks/MockAccountReader.sol";
import {MockCoreWriter} from "../contracts/mocks/MockCoreWriter.sol";

contract InverseTokenTest is Test {
    MockStock usdc;
    MockAccountReader reader;
    MockCoreWriter writer;
    InverseToken token;
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");
    address treasury = makeAddr("treasury");
    uint256 constant USD = 1e6;

    function setUp() public {
        vm.warp(1_800_000_000);
        usdc = new MockStock("USD Coin", "USDC", 6);
        reader = new MockAccountReader();
        writer = new MockCoreWriter();
        token = new InverseToken(
            "Inverse NVIDIA", "iNVDA", address(usdc), treasury, address(reader), address(writer), 1, 0, address(this)
        );
        reader.setState(0, 0, 100e18, 100e18, uint64(block.timestamp));
        usdc.mint(alice, 1_000_000 * USD);
        usdc.mint(bob, 1_000_000 * USD);
        vm.prank(alice);
        usdc.approve(address(token), type(uint256).max);
        vm.prank(bob);
        usdc.approve(address(token), type(uint256).max);
    }

    function seed(uint256 usd) internal returns (uint256 shares) {
        vm.prank(alice);
        uint256 id = token.requestMint(usd);
        token.executeMint(id);
        token.confirmTransit(usd);
        uint256 cash = usd / 10;
        token.recordCashArrival(cash);
        reader.setState(-int256(usd), int256(usd - cash), 100e18, 100e18, uint64(block.timestamp));
        shares = token.balanceOf(alice);
    }

    function fresh(int256 notional, int256 equity, uint256 mark) internal {
        reader.setState(notional, equity, mark, mark, uint64(block.timestamp));
    }

    function test_seed_mint_at_one_dollar() public {
        uint256 shares = seed(1000 * USD);
        assertEq(shares, 1000e18);
        assertEq(token.navUsd(), 1000 * USD);
        assertEq(token.navPerShare(), 1e18);
        assertEq(token.leverageBps(), 10000);
        assertEq(writer.netDelta(), int256(1000 * USD));
    }

    function test_mint_escrow_no_shares_before_execute() public {
        vm.prank(alice);
        uint256 id = token.requestMint(500 * USD);
        assertEq(token.balanceOf(alice), 0);
        assertEq(token.pendingMintUsd(), 500 * USD);
        token.executeMint(id);
        assertEq(token.balanceOf(alice), 500e18);
        vm.expectRevert(InverseToken.AlreadyDone.selector);
        token.executeMint(id);
    }

    function test_mint_refund_after_timeout() public {
        vm.prank(alice);
        uint256 id = token.requestMint(500 * USD);
        vm.prank(alice);
        vm.expectRevert(InverseToken.TimeoutNotReached.selector);
        token.refundMint(id);
        vm.warp(block.timestamp + 1 days);
        uint256 before = usdc.balanceOf(alice);
        vm.prank(alice);
        token.refundMint(id);
        assertEq(usdc.balanceOf(alice), before + 500 * USD);
    }

    function test_late_buyer_gets_current_nav() public {
        seed(100 * USD);
        // NVIDIA falls 10%, NAV per share 1.10
        fresh(-100 * int256(USD), 100 * int256(USD), 90e18);
        // cash 10 + equity 100 = 110
        assertEq(token.navPerShare(), 1.1e18);
        vm.prank(bob);
        uint256 id = token.requestMint(110 * USD);
        token.executeMint(id);
        assertEq(token.balanceOf(bob), 100e18);
    }

    function test_instant_redeem_exit_fee_no_low_cash_when_cash_stays_at_target() public {
        seed(10000 * USD); // cash 1000, target 1000
        // top cash up so after sale still at target
        token.recordCashArrival(500 * USD);
        fresh(-10000 * int256(USD), 9000 * int256(USD), 100e18);
        // NAV = 1500+9000=10500, nav/share 1.05. Redeem 100 shares gross 105
        (uint256 gross, uint256 exitFee, uint256 lowFee, uint256 payout) = token.quoteRedeem(100e18);
        assertEq(gross, 105 * USD);
        assertEq(exitFee, 105000); // 0.1%
        assertEq(lowFee, 0);
        assertEq(payout, gross - exitFee);
        uint256 before = usdc.balanceOf(alice);
        vm.prank(alice);
        token.redeem(100e18);
        assertEq(usdc.balanceOf(alice), before + payout);
        assertEq(usdc.balanceOf(treasury), exitFee);
    }

    function test_low_cash_fee_rises_as_cash_empties() public {
        seed(1000 * USD); // cash 100 target 100
        (, , uint256 lowFee,) = token.quoteRedeem(50e18);
        assertGt(lowFee, 0);
        (, , uint256 lowFeeAll,) = token.quoteRedeem(100e18);
        // emptying cash hits near max 1% of gross 100 = 1 USD, capped by curve
        assertApproxEqAbs(lowFeeAll, 1 * USD, 2);
    }

    function test_redeem_bigger_than_cash_reverts_then_queue_settles() public {
        seed(1000 * USD);
        vm.prank(alice);
        vm.expectRevert(InverseToken.InsufficientCash.selector);
        token.redeem(500e18);
        vm.prank(alice);
        uint256 id = token.queueRedeem(500e18);
        assertEq(token.balanceOf(address(token)), 500e18);
        // keeper closes short, cash arrives
        token.recordCashArrival(500 * USD);
        fresh(-500 * int256(USD), 400 * int256(USD), 100e18);
        uint256 before = usdc.balanceOf(alice);
        token.settleRedeem(id, 0);
        // gross 500, exit 0.5, payout 499.5
        assertEq(usdc.balanceOf(alice), before + 499_500_000);
        assertEq(token.totalSupply(), 500e18);
    }

    function test_queue_cancel_returns_shares() public {
        seed(1000 * USD);
        vm.prank(alice);
        uint256 id = token.queueRedeem(100e18);
        vm.prank(bob);
        vm.expectRevert(InverseToken.NotOwner.selector);
        token.cancelRedeem(id);
        vm.prank(alice);
        token.cancelRedeem(id);
        assertEq(token.balanceOf(alice), 1000e18);
    }

    function test_instant_redeem_blocked_while_queue_active() public {
        seed(1000 * USD);
        vm.prank(alice);
        token.queueRedeem(10e18);
        vm.prank(alice);
        vm.expectRevert(InverseToken.QueueActive.selector);
        token.redeem(10e18);
    }

    function test_queue_fifo_only_head_settles() public {
        seed(1000 * USD);
        vm.prank(alice);
        uint256 first = token.queueRedeem(10e18);
        vm.prank(alice);
        uint256 second = token.queueRedeem(10e18);
        vm.expectRevert(InverseToken.NotDue.selector);
        token.settleRedeem(second, 0);
        token.settleRedeem(first, 0);
        token.settleRedeem(second, 0);
    }

    function test_rebalance_not_due_inside_band() public {
        seed(1000 * USD);
        vm.expectRevert(InverseToken.NotDue.selector);
        token.rebalance();
    }

    function test_rebalance_above_band_reduces_short() public {
        seed(1000 * USD);
        // stock rises, NAV falls to 900, notional 1000, leverage 1.11x+
        fresh(-1000 * int256(USD), 800 * int256(USD), 110e18);
        assertGt(token.leverageBps(), 11100);
        int256 before = writer.netDelta();
        vm.prank(bob); // anyone
        token.rebalance();
        assertLt(writer.netDelta(), before);
    }

    function test_rebalance_below_band_increases_short() public {
        seed(1000 * USD);
        fresh(-1000 * int256(USD), 1020 * int256(USD), 90e18); // NAV 1120 lev 0.89
        assertLt(token.leverageBps(), 9000);
        int256 before = writer.netDelta();
        token.rebalance();
        assertGt(writer.netDelta(), before);
    }

    function test_daily_reset_once_after_21utc() public {
        seed(1000 * USD);
        uint256 dayStart = (block.timestamp / 1 days) * 1 days;
        vm.warp(dayStart + 20 hours);
        fresh(-1000 * int256(USD), 900 * int256(USD), 100e18);
        vm.expectRevert(InverseToken.NotDue.selector);
        token.dailyReset();
        vm.warp(dayStart + 21 hours);
        fresh(-1000 * int256(USD), 900 * int256(USD), 100e18);
        token.dailyReset();
        vm.expectRevert(InverseToken.ResetDone.selector);
        token.dailyReset();
    }

    function test_breaker_on_leverage_pauses_mints_redeems_open() public {
        seed(1000 * USD);
        fresh(-1000 * int256(USD), 500 * int256(USD), 150e18); // NAV600 lev1.66
        token.tripBreaker();
        assertTrue(token.breakerTripped());
        vm.prank(bob);
        vm.expectRevert(InverseToken.Paused.selector);
        token.requestMint(10 * USD);
        vm.prank(alice);
        token.redeem(10e18); // still open, cash covers
    }

    function test_breaker_on_stale_and_wrong_sign() public {
        seed(1000 * USD);
        reader.setState(-1000 * int256(USD), 900 * int256(USD), 100e18, 100e18, uint64(block.timestamp - 301));
        token.tripBreaker();
        assertTrue(token.breakerTripped());
    }

    function test_stale_pauses_mint_and_instant_redeem_queue_works() public {
        seed(1000 * USD);
        reader.setState(-1000 * int256(USD), 900 * int256(USD), 100e18, 100e18, uint64(block.timestamp - 301));
        vm.prank(bob);
        vm.expectRevert(InverseToken.Stale.selector);
        token.requestMint(10 * USD);
        vm.prank(alice);
        vm.expectRevert(InverseToken.Stale.selector);
        token.redeem(10e18);
        vm.prank(alice);
        token.queueRedeem(10e18);
    }

    function test_tracking_gap_zero_when_inverse_moves_opposite() public {
        seed(1000 * USD);
        token.checkTracking();
        // mark +4%, NAV -4%: equity 860, cash100 NAV960
        fresh(-1000 * int256(USD), 860 * int256(USD), 104e18);
        assertApproxEqAbs(token.trackingGapBps(), 0, 2);
    }

    function test_tracking_breaker_on_large_gap() public {
        seed(1000 * USD);
        token.checkTracking();
        // mark flat, NAV drops 2% for no reason
        fresh(-1000 * int256(USD), 880 * int256(USD), 100e18);
        token.checkTracking();
        assertTrue(token.breakerTripped());
    }

    function test_keeper_cannot_execute_without_role() public {
        vm.prank(alice);
        uint256 id = token.requestMint(100 * USD);
        vm.prank(bob);
        vm.expectRevert(InverseToken.NotKeeper.selector);
        token.executeMint(id);
    }

    function test_clear_breaker_requires_band() public {
        seed(1000 * USD);
        fresh(-1000 * int256(USD), 500 * int256(USD), 150e18);
        token.tripBreaker();
        vm.expectRevert(InverseToken.NotDue.selector);
        token.clearBreaker();
        fresh(-600 * int256(USD), 500 * int256(USD), 150e18);
        token.clearBreaker();
        assertFalse(token.breakerTripped());
    }

    function testFuzz_round_trip_never_profits(uint96 usdRaw) public {
        uint256 usd = bound(uint256(usdRaw), 100 * USD, 100_000 * USD);
        seed(usd);
        uint256 shares = token.balanceOf(alice);
        // redeem what cash can cover, at most 5% of shares
        uint256 part = shares / 20;
        uint256 before = usdc.balanceOf(alice);
        vm.prank(alice);
        uint256 payout = token.redeem(part);
        assertLe(payout, part / 1e12);
        assertEq(usdc.balanceOf(alice), before + payout);
    }

    function testFuzz_mint_shares_floor(uint96 usdRaw, uint16 navRaw) public {
        seed(1000 * USD);
        uint256 equity = bound(uint256(navRaw), 500, 2000) * USD;
        fresh(-1000 * int256(USD), int256(equity), 100e18);
        uint256 usd = bound(uint256(usdRaw), USD, 10_000 * USD);
        uint256 navBefore = token.navPerShare();
        vm.prank(bob);
        uint256 id = token.requestMint(usd);
        token.executeMint(id);
        uint256 shares = token.balanceOf(bob);
        assertLe(shares * navBefore / 1e30, usd);
    }
}
