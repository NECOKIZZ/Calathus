// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {InverseToken} from "../contracts/InverseToken.sol";
import {MockStock} from "../contracts/mocks/MockStock.sol";
import {MockAccountReader} from "../contracts/mocks/MockAccountReader.sol";
import {MockCoreWriter} from "../contracts/mocks/MockCoreWriter.sol";

/// PR #2 second round: LiquidV vault pattern, derived cash, cloid order
/// tracking with position proof, transit pause, seed at fill.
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
        vm.warp(1_800_000_000); // Friday 2027-01-15 08:00 UTC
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

    function fresh(int256 notional, int256 equity, uint256 mark) internal {
        reader.setState(notional, equity, mark, mark, uint64(block.timestamp));
    }

    /// Simulate the keeper confirming orderStatus=filled, a later fresh reading
    /// showing the position moved, and any transit landing.
    function settle(int256 notional, int256 equity, uint256 mark) internal {
        uint128 cloid = token.outstandingCloid();
        int256 delta = token.outstandingDeltaUsd();
        if (cloid != 0) {
            token.confirmOrderStatus(cloid, uint256(delta < 0 ? -delta : delta));
        }
        vm.roll(block.number + 1);
        vm.warp(block.timestamp + 1);
        fresh(notional, equity, mark);
        if (cloid != 0) assertTrue(token.confirmOrder(cloid), "order confirms");
        InverseToken.TransitKind kind = token.transitKind();
        uint256 amount = token.transitAmountUsd();
        if (kind == InverseToken.TransitKind.FromCore) {
            writer.releaseUsd(address(usdc), address(token), amount);
        }
        if (kind != InverseToken.TransitKind.None) token.confirmTransit();
    }

    /// Seed with alice: 1% seed fee, 10% cash, 90% margin, short = net NAV.
    function seed(uint256 usd) internal returns (uint256 shares) {
        vm.prank(alice);
        token.commitSeed(usd);
        token.executeSeed();
        uint256 net = usd - usd / 100;
        uint256 equity = net * 90 / 100;
        settle(-int256(net), int256(equity), 100e18);
        shares = token.balanceOf(alice);
    }

    // ------------------------------------------------------------- seed
    function test_seed_fee_first_shares_at_fill() public {
        uint256 shares = seed(1000 * USD);
        assertEq(shares, 990e18, "net of 1% seed fee at $1");
        assertEq(usdc.balanceOf(treasury), 10 * USD, "seed fee to treasury");
        assertEq(token.navUsd(), 990 * USD);
        assertEq(token.navPerShare(), 1e18);
        assertEq(token.freeCashUsd(), 99 * USD, "10% cash target");
        assertEq(token.leverageBps(), 10000);
        assertTrue(token.seeded());
    }

    function test_seed_below_target_cannot_execute_and_expires_to_refund() public {
        vm.prank(alice);
        token.commitSeed(50 * USD);
        vm.expectRevert(InverseToken.NotDue.selector);
        token.executeSeed();
        vm.expectRevert(InverseToken.SeedClosed.selector);
        token.refundSeed();
        vm.warp(block.timestamp + 7 days + 1);
        uint256 before = usdc.balanceOf(alice);
        vm.prank(alice);
        token.refundSeed();
        assertEq(usdc.balanceOf(alice), before + 50 * USD, "full refund");
    }

    function test_seed_commit_for_receiver() public {
        vm.prank(bob);
        token.commitSeedFor(alice, 1000 * USD);
        token.executeSeed();
        settle(-990 * int256(USD), 891 * int256(USD), 100e18);
        assertEq(token.balanceOf(alice), 990e18);
        assertEq(token.balanceOf(bob), 0);
    }

    function test_mint_before_seed_reverts() public {
        vm.prank(alice);
        vm.expectRevert(InverseToken.NotSeeded.selector);
        token.mint(100 * USD, 0, alice, 0);
    }

    // ------------------------------------------------------------- cash / keeper
    function test_cash_derived_from_balance_keeper_cannot_inflate() public {
        seed(1000 * USD);
        // No keeper-set cash exists; confirming a transit that never started reverts.
        vm.expectRevert(InverseToken.NotDue.selector);
        token.confirmTransit();
        // A donation is real backing and lifts NAV pro rata; it cannot be drained.
        usdc.mint(address(token), 99 * USD);
        assertEq(token.freeCashUsd(), 198 * USD);
        assertEq(token.navUsd(), 1089 * USD);
        uint256 before = usdc.balanceOf(alice);
        vm.prank(alice);
        uint256 payout = token.redeem(99e18, 0, alice, 0);
        assertLe(payout, 110 * USD, "at most NAV value of the shares");
        assertEq(usdc.balanceOf(alice), before + payout);
    }

    function test_corewriter_called_by_token_not_adapter() public {
        seed(1000 * USD);
        assertEq(writer.lastCaller(), address(token), "token itself is the HL account");
        assertTrue(writer.lastCloid() != 0, "order carried a cloid");
    }

    function test_guardian_and_keeper_zero_checks() public {
        vm.expectRevert(InverseToken.ZeroAddress.selector);
        token.setKeeper(address(0));
        vm.expectRevert(InverseToken.ZeroAddress.selector);
        token.setGuardian(address(0));
        vm.prank(alice);
        vm.expectRevert(InverseToken.NotGuardian.selector);
        token.setGuardian(bob);
        token.setGuardian(bob);
        assertEq(token.guardian(), bob);
    }

    // ------------------------------------------------------------- mint
    function test_instant_mint_trade_cost_kept_and_short_grows() public {
        seed(1000 * USD);
        vm.prank(bob);
        uint256 shares = token.mint(100 * USD, 99e18, bob, 0);
        assertEq(shares, 99_950_000_000_000_000_000, "0.05% trade cost kept");
        assertEq(usdc.balanceOf(treasury), 10 * USD, "trade cost not to treasury");
        uint128 cloid = token.outstandingCloid();
        int256 delta = token.outstandingDeltaUsd();
        assertTrue(cloid != 0);
        assertEq(delta, int256(100 * USD), "short grows by gross");
        settle(-1090 * int256(USD), 981 * int256(USD), 100e18);
        assertEq(token.navUsd(), 1090 * USD);
        assertEq(token.freeCashUsd(), 109 * USD, "cash back at 10% target");
        assertEq(token.leverageBps(), 10000);
    }

    function test_mint_min_shares_protects_buyer() public {
        seed(1000 * USD);
        vm.prank(bob);
        vm.expectRevert();
        token.mint(100 * USD, 101e18, bob, 0);
    }

    function test_request_mint_priced_at_execution_not_request() public {
        seed(1000 * USD);
        vm.prank(bob);
        uint256 id = token.requestMint(110 * USD, 0, bob);
        assertEq(token.balanceOf(bob), 0, "escrow only");
        assertEq(token.navUsd(), 990 * USD, "escrow is not NAV");
        // NVIDIA falls 10%: NAV/share 1.10 before execution.
        fresh(-990 * int256(USD), 990 * int256(USD), 90e18);
        assertEq(token.navPerShare(), 1.1e18);
        uint256 shares = token.executeMint(id);
        assertApproxEqAbs(shares, 99_950_000_000_000_000_000, 1e15, "priced at 1.10, less trade cost");
    }

    function test_request_mint_refund_after_timeout() public {
        seed(1000 * USD);
        vm.prank(bob);
        uint256 id = token.requestMint(100 * USD, 0, bob);
        vm.prank(bob);
        vm.expectRevert(InverseToken.TimeoutNotReached.selector);
        token.refundMint(id);
        vm.warp(block.timestamp + 1 days);
        uint256 before = usdc.balanceOf(bob);
        vm.prank(bob);
        token.refundMint(id);
        assertEq(usdc.balanceOf(bob), before + 100 * USD);
    }

    function test_sub10_mint_held_in_pending_trade_fee_still_charged() public {
        seed(1000 * USD);
        uint256 callsBefore = writer.calls();
        vm.prank(bob);
        uint256 shares = token.mint(5 * USD, 0, bob, 0);
        assertEq(shares, 4_997_500_000_000_000_000);
        assertEq(token.pendingTradeUsd(), int256(5 * USD), "held under $10");
        assertEq(writer.calls(), callsBefore, "no order placed");
        uint128 cloid = token.outstandingCloid();
        assertEq(cloid, 0);
    }

    // ------------------------------------------------------------- transit
    function test_transit_pauses_instant_but_queue_stays_open() public {
        seed(1000 * USD);
        vm.prank(bob);
        token.mint(100 * USD, 0, bob, 0); // order + transit now outstanding
        vm.prank(bob);
        vm.expectRevert();
        token.mint(10 * USD, 0, bob, 0);
        vm.prank(alice);
        vm.expectRevert();
        token.redeem(10e18, 0, alice, 0);
        vm.prank(alice);
        uint256 id = token.requestRedeem(10e18, alice);
        assertEq(id, 0, "queue stays open");
        settle(-1090 * int256(USD), 981 * int256(USD), 100e18);
        // No double count after arrival: cash 109 + equity 981 = NAV 1090.
        assertEq(token.navUsd(), 1090 * USD);
    }

    function test_confirm_transit_requires_observed_arrival() public {
        vm.prank(alice);
        token.commitSeed(1000 * USD);
        token.executeSeed();
        // Reader still shows no Core cash: arrival not observed.
        vm.expectRevert(InverseToken.NotDue.selector);
        token.confirmTransit();
    }

    // ------------------------------------------------------------- redeem
    function test_instant_redeem_cuts_short_and_refills_cash() public {
        seed(1000 * USD);
        uint256 before = usdc.balanceOf(alice);
        vm.prank(alice);
        uint256 payout = token.redeem(50e18, 49 * USD, alice, 0);
        assertEq(usdc.balanceOf(alice), before + payout);
        uint128 cloid = token.outstandingCloid();
        int256 delta = token.outstandingDeltaUsd();
        assertTrue(cloid != 0, "cut order placed in the same call");
        assertEq(delta, -49 * int256(USD), "short cut by NAV that left, floored to $1 step");
        assertEq(writer.lastPriceLimit(), 100_500_000_000_000_000_000, "IOC limit +0.5%");
        settle(-940_275_000, 846_247_500, 100e18);
        assertApproxEqAbs(token.leverageBps(), 10000, 5, "leverage restored, no jump");
        assertApproxEqAbs(token.freeCashUsd(), token.navUsd() / 10, 2, "cash back at target");
    }

    function test_redeem_bigger_than_cash_reverts_cleanly() public {
        seed(1000 * USD);
        vm.prank(alice);
        vm.expectRevert(InverseToken.InsufficientCash.selector);
        token.redeem(500e18, 0, alice, 0);
    }

    function test_kept_fees_do_not_trip_tracking() public {
        seed(1000 * USD);
        vm.prank(alice);
        token.redeem(90e18, 0, alice, 0); // large sale, low-cash fee kept
        int256 gap = token.checkTracking();
        assertApproxEqAbs(gap, 0, 2, "kept fees excluded from token return");
        assertFalse(token.breakerTripped());
    }

    function test_redeem_up_to_queues_remainder() public {
        seed(1000 * USD);
        vm.prank(alice);
        (uint256 payout, uint256 redeemed, uint256 queued) = token.redeemUpTo(500e18, 0, alice);
        assertGt(payout, 0);
        assertGt(redeemed, 0);
        assertGt(queued, 0);
        assertEq(redeemed + queued, 500e18);
        assertEq(token.queuedShares(), queued);
    }

    // ------------------------------------------------------------- queue
    function test_queue_minimum_rejects_dust() public {
        seed(1000 * USD);
        vm.prank(alice);
        vm.expectRevert();
        token.requestRedeem(1, alice);
        vm.prank(alice);
        vm.expectRevert();
        token.requestRedeem(5e18, alice); // $5 gross under the $10 minimum
    }

    function test_instant_redeem_allowed_above_queue_need() public {
        seed(1000 * USD);
        vm.prank(alice);
        token.requestRedeem(10e18, alice); // queue need $10, cash $99
        vm.prank(alice);
        uint256 payout = token.redeem(50e18, 0, alice, 0);
        assertGt(payout, 49 * USD, "dust queue does not block instant sales");
    }

    function test_queue_funding_crystallises_at_fill_and_pays() public {
        seed(1000 * USD);
        vm.prank(alice);
        uint256 id = token.requestRedeem(500e18, alice);
        uint256 paid = token.processRedemptions(1);
        assertEq(paid, 0, "funding order first");
        uint128 cloid = token.outstandingCloid();
        int256 delta = token.outstandingDeltaUsd();
        assertTrue(cloid != 0);
        assertLt(delta, 0, "short cut to fund the queue");
        uint256 before = usdc.balanceOf(alice);
        // Per-call cap funds it in two rounds: -247 then the remaining -154.
        settle(-743 * int256(USD), 891 * int256(USD), 100e18);
        settle(-589 * int256(USD), 891 * int256(USD), 100e18);
        paid = token.processRedemptions(1);
        assertEq(paid, 1);
        // Gross 500, exit 0.5, closing capped at 0.05% = 0.25, payout 499.25.
        assertEq(usdc.balanceOf(alice), before + 499_250_000);
        assertEq(token.totalSupply(), 490e18);
        fresh(-589 * int256(USD), 490 * int256(USD), 100e18);
        assertApproxEqAbs(token.navUsd(), 490 * USD, USD);
    }

    function test_queue_cancel_returns_shares() public {
        seed(1000 * USD);
        vm.prank(alice);
        uint256 id = token.requestRedeem(100e18, alice);
        vm.prank(bob);
        vm.expectRevert(InverseToken.NotOwner.selector);
        token.cancelRedeem(id);
        vm.prank(alice);
        token.cancelRedeem(id);
        assertEq(token.balanceOf(alice), 990e18);
        assertEq(token.queuedShares(), 0);
    }

    function test_netting_batch_mint_and_queue_single_net_trade() public {
        seed(1000 * USD);
        vm.prank(bob);
        token.requestMint(200 * USD, 0, bob);
        vm.prank(alice);
        token.requestRedeem(200e18, alice);
        uint256 callsBefore = writer.calls();
        token.processBatch(1, 1);
        assertGt(token.balanceOf(bob), 199e18, "mint executed");
        uint128 cloid = token.outstandingCloid();
        assertEq(cloid, 0, "mint and sale netted, no order");
        assertEq(writer.calls(), callsBefore, "no trade sent");
        assertLt(token.pendingTradeUsd(), 100_000, "only the closing-fee remainder");
        assertGt(token.pendingTradeUsd(), 0);
    }

    // ------------------------------------------------------------- orders
    function test_confirm_order_requires_keeper_status_and_position_move() public {
        seed(1000 * USD);
        vm.prank(bob);
        token.mint(100 * USD, 0, bob, 0);
        uint128 cloid = token.outstandingCloid();
        vm.roll(block.number + 1);
        vm.warp(block.timestamp + 1);
        fresh(-1090 * int256(USD), 981 * int256(USD), 100e18);
        vm.expectRevert(InverseToken.NotDue.selector);
        token.confirmOrder(cloid); // keeper has not attested orderStatus
        token.confirmOrderStatus(cloid, 100 * USD);
        // Position has not actually moved in this reading.
        fresh(-990 * int256(USD), 981 * int256(USD), 100e18);
        assertFalse(token.confirmOrder(cloid), "attestation alone does not finalise");
        fresh(-1090 * int256(USD), 981 * int256(USD), 100e18);
        assertTrue(token.confirmOrder(cloid));
    }

    function test_fail_order_restores_pending_and_trips_breaker() public {
        seed(1000 * USD);
        vm.prank(bob);
        token.mint(100 * USD, 0, bob, 0);
        uint128 cloid = token.outstandingCloid();
        vm.warp(block.timestamp + 1);
        fresh(-990 * int256(USD), 981 * int256(USD), 100e18); // unmoved
        token.failOrder(cloid, 1); // iocCancelRejected
        assertEq(token.pendingTradeUsd(), int256(100 * USD), "obligation restored");
        assertTrue(token.breakerTripped());
    }

    function test_expire_order_after_timeout() public {
        seed(1000 * USD);
        vm.prank(bob);
        token.mint(100 * USD, 0, bob, 0);
        uint128 cloid = token.outstandingCloid();
        vm.expectRevert(InverseToken.TimeoutNotReached.selector);
        token.expireOrder(cloid);
        vm.warp(block.timestamp + 301);
        fresh(-990 * int256(USD), 981 * int256(USD), 100e18);
        token.expireOrder(cloid);
        uint128 afterCloid = token.outstandingCloid();
        assertEq(afterCloid, 0);
    }

    function test_one_outstanding_order_globally() public {
        seed(1000 * USD);
        vm.prank(bob);
        token.mint(100 * USD, 0, bob, 0);
        vm.expectRevert(InverseToken.OrderOutstanding.selector);
        token.rebalance(0);
    }

    // ------------------------------------------------------------- rebalance / reset
    function test_rebalance_not_due_inside_band() public {
        seed(1000 * USD);
        vm.expectRevert(InverseToken.NotDue.selector);
        token.rebalance(0);
    }

    function test_rebalance_capped_and_price_limited() public {
        seed(1000 * USD);
        // Stock rips: NAV 600, short 990, leverage 1.65x. Delta to target is
        // -390 but the per-call cap is 25% of NAV = 150.
        fresh(-990 * int256(USD), 501 * int256(USD), 150e18);
        token.rebalance(0);
        int256 delta = token.outstandingDeltaUsd();
        assertEq(delta, -150 * int256(USD), "size cap per call");
        assertEq(writer.lastPriceLimit(), 150_750_000_000_000_000_000, "mark +0.5% limit");
    }

    function test_rebalance_size_step_rounding() public {
        seed(1000 * USD);
        token.setSizeStepUsd(7 * USD);
        fresh(-990 * int256(USD), 760 * int256(USD), 110e18); // NAV 859, delta -131
        token.rebalance(0);
        int256 delta = token.outstandingDeltaUsd();
        assertEq(delta, -126 * int256(USD), "floored to the $7 size step");
    }

    function test_daily_reset_skips_sub10_gap() public {
        seed(1000 * USD);
        uint256 dayStart = (block.timestamp / 1 days) * 1 days;
        vm.warp(dayStart + 21 hours);
        fresh(-990 * int256(USD), 896 * int256(USD), 100e18); // NAV 995, gap $5
        uint256 callsBefore = writer.calls();
        uint128 cloid = token.dailyReset();
        assertEq(cloid, 0, "sub-$10 reset skipped");
        assertEq(writer.calls(), callsBefore);
        vm.expectRevert(InverseToken.ResetDone.selector);
        token.dailyReset();
    }

    function test_daily_reset_trades_to_target_after_21utc() public {
        seed(1000 * USD);
        uint256 dayStart = (block.timestamp / 1 days) * 1 days;
        vm.warp(dayStart + 20 hours);
        fresh(-990 * int256(USD), 801 * int256(USD), 100e18);
        vm.expectRevert(InverseToken.NotDue.selector);
        token.dailyReset();
        vm.warp(dayStart + 21 hours);
        fresh(-990 * int256(USD), 801 * int256(USD), 100e18); // NAV 900
        token.dailyReset();
        int256 delta = token.outstandingDeltaUsd();
        assertEq(delta, -90 * int256(USD));
        settle(-900 * int256(USD), 801 * int256(USD), 100e18);
        assertEq(token.leverageBps(), 10000);
    }

    // ------------------------------------------------------------- breaker / tracking
    function test_breaker_trips_on_reader_revert() public {
        seed(1000 * USD);
        reader.setBroken(true);
        token.tripBreaker(); // must not revert
        assertTrue(token.breakerTripped());
        assertTrue(token.mintsPaused());
    }

    function test_breaker_trips_on_bad_nav_and_cuts_position() public {
        seed(1000 * USD);
        fresh(-990 * int256(USD), -200 * int256(USD), 200e18); // NAV negative
        token.tripBreaker();
        assertTrue(token.breakerTripped());
        token.breakerCut();
        int256 delta = token.outstandingDeltaUsd();
        assertLt(delta, 0, "breaker cuts the short, not only pauses");
    }

    function test_breaker_on_leverage_pauses_mints_redeems_open() public {
        seed(1000 * USD);
        fresh(-990 * int256(USD), 501 * int256(USD), 150e18); // NAV 600, 1.65x
        token.tripBreaker();
        assertTrue(token.breakerTripped());
        vm.prank(bob);
        vm.expectRevert(InverseToken.Paused.selector);
        token.mint(10 * USD, 0, bob, 0);
        vm.prank(alice);
        token.redeem(10e18, 0, alice, 0); // redeems stay open
    }

    function test_clear_breaker_requires_band() public {
        seed(1000 * USD);
        fresh(-990 * int256(USD), 501 * int256(USD), 150e18);
        token.tripBreaker();
        vm.expectRevert(InverseToken.NotDue.selector);
        token.clearBreaker();
        fresh(-600 * int256(USD), 501 * int256(USD), 150e18);
        token.clearBreaker();
        assertFalse(token.breakerTripped());
    }

    function test_tracking_gap_zero_when_inverse_moves_opposite() public {
        seed(1000 * USD);
        // Mark +4%, NAV -4%: equity 851.4, cash 99, NAV 950.4
        fresh(-990 * int256(USD), 851_400_000, 104e18);
        assertApproxEqAbs(token.trackingGapBps(), 0, 2);
        token.checkTracking();
        assertFalse(token.breakerTripped());
    }

    function test_tracking_breaker_on_large_gap() public {
        seed(1000 * USD);
        fresh(-990 * int256(USD), 871_200_000, 100e18); // NAV -2%, mark flat
        token.checkTracking();
        assertTrue(token.breakerTripped());
    }

    function test_stale_pauses_instant_queue_works() public {
        seed(1000 * USD);
        reader.setState(-990 * int256(USD), 891 * int256(USD), 100e18, 100e18, uint64(block.timestamp - 301));
        vm.prank(bob);
        vm.expectRevert(InverseToken.Stale.selector);
        token.mint(10 * USD, 0, bob, 0);
        vm.prank(alice);
        token.requestRedeem(10e18, alice);
    }

    // ------------------------------------------------------------- fuzz
    function testFuzz_round_trip_never_profits(uint96 usdRaw) public {
        seed(100_000 * USD);
        uint256 usd = bound(uint256(usdRaw), 100 * USD, 10_000 * USD);
        vm.prank(bob);
        uint256 shares = token.mint(usd, 0, bob, 0);
        uint256 nav = token.navUsd();
        settle(-int256(nav), int256(nav * 90 / 100), 100e18);
        uint256 part = shares / 20;
        vm.prank(bob);
        uint256 payout = token.redeem(part, 0, bob, 0);
        assertLe(payout, usd / 20 + USD, "round trip cannot profit beyond rounding");
    }

    function testFuzz_mint_shares_floor(uint96 usdRaw, uint16 navRaw) public {
        seed(1000 * USD);
        uint256 equity = bound(uint256(navRaw), 500, 2000) * USD;
        fresh(-990 * int256(USD), int256(equity), 100e18);
        uint256 usd = bound(uint256(usdRaw), 10 * USD, 1000 * USD);
        uint256 navBefore = token.navPerShare();
        vm.prank(bob);
        uint256 shares = token.mint(usd, 0, bob, 0);
        assertLe(shares * navBefore / 1e30, usd);
    }
}
