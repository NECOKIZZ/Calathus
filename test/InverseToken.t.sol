// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {InverseToken} from "../contracts/InverseToken.sol";
import {MockStock} from "../contracts/mocks/MockStock.sol";
import {MockHyperCore} from "../contracts/mocks/MockHyperCore.sol";
import {CoreActions} from "../contracts/interfaces/ICoreWriter.sol";

/// Agent model (Bounce / LiquidV): the token owns its HyperCore account, approved
/// trade-only agents hedge, NAV = EVM USDC + bridging + spot USDC + perp account value.
/// The mock HyperCore decodes the real CoreWriter bytes and keeps real balances.
contract InverseTokenTest is Test {
    MockStock usdc;
    MockHyperCore core;
    InverseToken token;
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");
    address agent = makeAddr("agent");
    address treasury = makeAddr("treasury");
    uint256 constant USD = 1e6;
    uint32 constant DEX = 1; // a HIP-3 perp dex index
    uint32 constant SPOT = type(uint32).max;

    // The token dropped these views to stay under the size limit; the runner works them
    // out the same way (runner/src/contract.mjs).
    function _lev() internal view returns (uint256) {
        uint256 nav = token.totalAssetsUsd();
        if (nav == 0) return 0;
        int256 n = token.state().signedNotionalUsd;
        return (n < 0 ? uint256(-n) : uint256(n)) * 10000 / nav;
    }

    function _rebalanceDue() internal view returns (bool) {
        if (!token.seeded()) return false;
        if (token.state().signedNotionalUsd > 0) return true;
        uint256 lev = _lev();
        if (lev < 9000 || lev > 11100) return true;
        return block.timestamp % 1 days >= 21 hours && token.lastResetDay() != block.timestamp / 1 days;
    }

    function _queuedGross() internal view returns (uint256) {
        return (token.queuedShares() * token.navPerShare() + 1e30 - 1) / 1e30;
    }

    function setUp() public {
        vm.warp(1_800_000_000); // Friday 2027-01-15 08:00 UTC
        usdc = new MockStock("USD Coin", "USDC", 6);
        core = new MockHyperCore(address(usdc), DEX);
        token = _deploy();
        core.setAccount(address(token));
        core.setExists(true);
        token.setAgent(0, agent);
        usdc.mint(alice, 1_000_000 * USD);
        usdc.mint(bob, 1_000_000 * USD);
        vm.prank(alice);
        usdc.approve(address(token), type(uint256).max);
        vm.prank(bob);
        usdc.approve(address(token), type(uint256).max);
    }

    function _deploy() internal returns (InverseToken) {
        return new InverseToken(
            "Inverse NVIDIA",
            "iNVDA",
            address(usdc),
            treasury,
            address(core),
            address(core),
            address(core),
            7,
            DEX,
            address(this)
        );
    }

    /// Let a money move settle: past the 5 s and 20 L1 block freeze.
    function settle() internal {
        vm.warp(block.timestamp + 6);
        vm.roll(block.number + 1);
        core.advance(21);
    }

    /// What an agent does off chain, through its own key: keep 10% cash on HyperEVM,
    /// the rest as perp margin, short = NAV, then record a checkpoint.
    function hedge() internal {
        uint256 nav = token.totalAssetsUsd();
        uint256 idle = token.idleUsd();
        uint256 target = nav / 10;
        vm.startPrank(agent);
        if (idle > target) {
            token.bridgeToCore(idle - target);
            vm.stopPrank();
            settle();
            vm.startPrank(agent);
            token.moveToPerp(core.spotUsdc());
        } else if (target > idle) {
            token.moveToSpot(target - idle);
            vm.stopPrank();
            settle();
            vm.startPrank(agent);
            token.bridgeToEvm(target - idle);
        }
        vm.stopPrank();
        settle();
        nav = token.totalAssetsUsd();
        int256 notional = core.size() * int256(core.markPx()) / 1e30;
        vm.prank(agent);
        core.agentTradeUsd(-int256(nav) - notional);
        core.advance(1);
        vm.prank(agent);
        token.checkpoint();
    }

    /// Shares bought less than 15 minutes ago can't queue (quick-resale charge); move past that.
    function _pastQuickWindow() internal {
        vm.warp(block.timestamp + 15 minutes);
        core.advance(1);
    }

    function seed(uint256 usd) internal returns (uint256 shares) {
        vm.prank(alice);
        token.commitSeed(usd);
        token.executeSeed();
        hedge();
        shares = token.balanceOf(alice);
    }

    // ------------------------------------------------------------------ seeding
    function test_seed_fee_first_shares_at_one_dollar() public {
        uint256 shares = seed(1000 * USD);
        assertEq(shares, 990e18, "net of the 1% seed fee, at $1");
        assertEq(usdc.balanceOf(treasury), 10 * USD, "seed fee to treasury");
        assertApproxEqAbs(token.totalAssetsUsd(), 990 * USD, 2);
        assertApproxEqAbs(token.navPerShare(), 1e18, 1e13);
        assertApproxEqAbs(_lev(), 10000, 1);
        assertApproxEqAbs(token.idleUsd(), 99 * USD, 1, "10% stays on HyperEVM");
    }

    function test_seed_pro_rata_and_commit_for() public {
        vm.prank(alice);
        token.commitSeed(120 * USD);
        vm.prank(bob);
        token.commitSeedFor(alice, 40 * USD);
        vm.prank(bob);
        token.commitSeed(40 * USD);
        assertEq(token.seedCommitterCount(), 2);
        token.executeSeed();
        assertEq(token.balanceOf(alice), 158.4e18);
        assertEq(token.balanceOf(bob), 39.6e18);
    }

    function test_seed_needs_target_and_commit_minimum() public {
        vm.prank(alice);
        token.commitSeed(50 * USD);
        vm.expectRevert(InverseToken.NotDue.selector);
        token.executeSeed();
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(InverseToken.CommitTooSmall.selector, USD / 2));
        token.commitSeed(USD / 2);
        vm.expectRevert(InverseToken.NotSeeded.selector);
        vm.prank(alice);
        token.mint(10 * USD, 0, alice);
    }

    function test_seed_money_cannot_be_bridged_before_seed() public {
        vm.prank(alice);
        token.commitSeed(50 * USD);
        assertEq(token.idleUsd(), 0);
        vm.prank(agent);
        vm.expectRevert(InverseToken.InsufficientCash.selector);
        token.bridgeToCore(1 * USD);
    }

    function test_seed_refund_and_one_reopen() public {
        vm.prank(alice);
        token.commitSeed(40 * USD);
        vm.prank(alice);
        vm.expectRevert(InverseToken.SeedClosed.selector);
        token.refundSeed();
        vm.warp(block.timestamp + 7 days + 1);
        vm.prank(bob);
        vm.expectRevert(InverseToken.SeedClosed.selector);
        token.commitSeed(60 * USD);
        uint256 before = usdc.balanceOf(alice);
        vm.prank(alice);
        token.refundSeed();
        assertEq(usdc.balanceOf(alice) - before, 40 * USD);
        token.reopenSeedWindow();
        vm.expectRevert(InverseToken.SeedClosed.selector);
        token.reopenSeedWindow();
        vm.prank(bob);
        token.commitSeed(200 * USD);
        token.executeSeed();
        assertTrue(token.seeded());
    }

    function test_execute_seed_after_deadline_reverts_refunds_only() public {
        vm.prank(alice);
        token.commitSeed(200 * USD);
        vm.warp(block.timestamp + 7 days + 1);
        vm.expectRevert(InverseToken.SeedClosed.selector);
        token.executeSeed(); // full, but late: deadline means deadline
        uint256 before = usdc.balanceOf(alice);
        vm.prank(alice);
        token.refundSeed();
        assertEq(usdc.balanceOf(alice) - before, 200 * USD);
    }

    function test_seed_committer_cap() public {
        for (uint256 i = 0; i < 256; ++i) {
            address who = address(uint160(0x1000 + i));
            vm.prank(alice);
            token.commitSeedFor(who, 1 * USD);
        }
        vm.prank(alice);
        vm.expectRevert(InverseToken.TooManyCommitters.selector);
        token.commitSeedFor(bob, 1 * USD);
    }

    // ------------------------------------------------------------------- agents
    function test_set_agent_sends_real_add_api_wallet_action() public {
        address a2 = makeAddr("agent2");
        token.setAgent(1, a2);
        assertEq(core.lastActionId(), CoreActions.ADD_API_WALLET);
        assertEq(core.lastAction(), abi.encodePacked(uint8(1), uint24(9), abi.encode(a2, "AGENT_1")));
        assertEq(core.agentByName("AGENT_1"), a2);
        assertTrue(token.isOperator(a2));
        token.setAgent(1, address(0));
        assertFalse(core.isAgent(a2), "revoked on Core");
        assertFalse(token.isOperator(a2), "and on HyperEVM");
        vm.expectRevert(InverseToken.BadSlot.selector);
        token.setAgent(3, a2);
        vm.prank(agent);
        vm.expectRevert(InverseToken.NotGuardian.selector);
        token.setAgent(1, agent);
    }

    function test_set_agent_needs_core_account() public {
        MockHyperCore c2 = new MockHyperCore(address(usdc), DEX);
        InverseToken t2 = new InverseToken(
            "x", "x", address(usdc), treasury, address(c2), address(c2), address(c2), 7, DEX, address(this)
        );
        c2.setAccount(address(t2));
        vm.expectRevert(InverseToken.NoCoreAccount.selector);
        t2.setAgent(0, agent);
    }

    function test_only_operators_move_money() public {
        seed(1000 * USD);
        vm.startPrank(bob);
        vm.expectRevert(InverseToken.NotOperator.selector);
        token.bridgeToCore(1 * USD);
        vm.expectRevert(InverseToken.NotOperator.selector);
        token.bridgeToEvm(1 * USD);
        vm.expectRevert(InverseToken.NotOperator.selector);
        token.moveToPerp(1 * USD);
        vm.expectRevert(InverseToken.NotOperator.selector);
        token.moveToSpot(1 * USD);
        vm.expectRevert(InverseToken.NotOperator.selector);
        token.checkpoint();
        vm.stopPrank();
    }

    function test_money_moves_use_hyper_evm_lib_encoding() public {
        seed(1000 * USD);
        vm.prank(agent);
        token.moveToSpot(5 * USD);
        assertEq(
            core.lastAction(),
            abi.encodePacked(
                uint8(1), uint24(13), abi.encode(address(token), address(0), DEX, SPOT, uint64(0), uint64(5e8))
            )
        );
        settle();
        vm.prank(agent);
        token.bridgeToEvm(5 * USD);
        assertEq(
            core.lastAction(),
            abi.encodePacked(
                uint8(1),
                uint24(13),
                abi.encode(
                    address(0x2000000000000000000000000000000000000000), address(0), SPOT, SPOT, uint64(0), uint64(5e8)
                )
            )
        );
        settle();
        assertEq(core.failedActions(), 0);
        assertApproxEqAbs(token.idleUsd(), 104 * USD, 1);
    }

    // ------------------------------------------------------- NAV and the freeze
    function test_nav_holds_across_a_bridge_and_freeze_blocks_trading() public {
        vm.prank(alice);
        token.commitSeed(1000 * USD);
        token.executeSeed();
        uint256 nav = token.totalAssetsUsd();
        vm.prank(agent);
        token.bridgeToCore(500 * USD);
        assertEq(token.totalAssetsUsd(), nav, "USDC in flight counted this L1 block");
        assertTrue(token.isFrozen());
        vm.prank(bob);
        vm.expectRevert(InverseToken.Frozen.selector);
        token.mint(10 * USD, 0, bob);
        vm.prank(alice);
        vm.expectRevert(InverseToken.Frozen.selector);
        token.redeem(1e18, 0, alice);
        vm.expectRevert(InverseToken.Frozen.selector);
        token.processRedemptions(1);
        // 5 seconds pass but only 1 L1 block: still frozen.
        vm.warp(block.timestamp + 6);
        core.advance(1);
        assertEq(token.totalAssetsUsd(), nav, "landed in spot next block");
        assertTrue(token.isFrozen());
        core.advance(20);
        assertFalse(token.isFrozen());
        vm.prank(alice);
        token.redeem(1e18, 0, alice);
    }

    function test_nav_tracks_minus_one_x() public {
        seed(1000 * USD);
        core.setPrices(110e18, 110e18);
        assertApproxEqRel(token.navPerShare(), 0.9e18, 1e14, "stock +10% = token -10%");
        assertApproxEqAbs(token.trackingGapBps(), 0, 1);
        assertTrue(_rebalanceDue(), "1.22x is outside the band");
        hedge();
        assertApproxEqAbs(_lev(), 10000, 2);
        assertApproxEqRel(token.navPerShare(), 0.9e18, 1e14);
    }

    function test_funding_flows_into_nav() public {
        seed(1000 * USD);
        core.applyFunding(int256(2 * USD));
        assertApproxEqAbs(token.totalAssetsUsd(), 992 * USD, 2);
    }

    // ---------------------------------------------------------------------- mint
    function test_mint_at_nav_keeps_trade_cost() public {
        seed(1000 * USD);
        uint256 nps = token.navPerShare();
        vm.prank(bob);
        uint256 shares = token.mint(100 * USD, 0, bob);
        assertEq(shares, uint256(99.95e6) * 1e30 / nps, "0.05% stays in the token");
        assertGt(token.navPerShare(), nps, "kept fee lifts NAV for holders");
        assertEq(usdc.balanceOf(treasury), 10 * USD, "no new treasury fee on mint");
    }

    function test_mint_min_shares_and_minimum() public {
        seed(1000 * USD);
        vm.prank(bob);
        vm.expectRevert();
        token.mint(100 * USD, 100e18, bob);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(InverseToken.MintTooSmall.selector, USD / 2));
        token.mint(USD / 2, 0, bob);
    }

    /// After a mint, the part of NAV the short doesn't cover stays under half of NAV, so
    /// a hedged token can at most double before the agents trade again.
    function test_mint_capped_while_unhedged() public {
        seed(1000 * USD);
        uint256 nav = token.totalAssetsUsd();
        vm.prank(bob);
        vm.expectRevert();
        token.mint(nav + 20 * USD, 0, bob);
        vm.prank(bob);
        token.mint(nav - 20 * USD, 0, bob);
        hedge();
        vm.prank(bob);
        token.mint(1900 * USD, 0, bob);
    }

    /// Audit 23 Dec, finding 3: a $200 seed with no short yet took a $2,302 mint under the
    /// old $2,500 floor. With no floor, nothing past half of NAV goes in unhedged.
    function test_small_unhedged_token_refuses_a_big_mint() public {
        vm.prank(alice);
        token.commitSeed(200 * USD);
        token.executeSeed();
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(InverseToken.HedgeBacklog.selector, 2500 * USD, 1250 * USD));
        token.mint(2302 * USD, 0, bob);
        // Once the agent shorts the seed, a buy the size of the token fits.
        vm.prank(agent);
        core.agentTradeUsd(-198 * int256(USD));
        vm.prank(bob);
        token.mint(198 * USD, 0, bob);
    }

    function test_mint_pauses_on_missed_heartbeat() public {
        seed(1000 * USD);
        vm.warp(block.timestamp + 26 hours + 1);
        core.advance(1);
        vm.prank(bob);
        vm.expectRevert(InverseToken.HeartbeatMissed.selector);
        token.mint(10 * USD, 0, bob);
        vm.prank(agent);
        token.checkpoint();
        vm.prank(bob);
        token.mint(10 * USD, 0, bob);
    }

    function test_mint_blocked_when_stale_wrong_sign_or_paused() public {
        seed(1000 * USD);
        core.setCoreTime(uint64(block.timestamp - 301));
        vm.prank(bob);
        vm.expectRevert(InverseToken.Stale.selector);
        token.mint(10 * USD, 0, bob);
        core.advance(1);
        vm.prank(agent);
        core.agentTradeUsd(2000 * int256(USD));
        vm.prank(bob);
        vm.expectRevert(InverseToken.WrongSign.selector);
        token.mint(10 * USD, 0, bob);
        vm.prank(agent);
        core.agentTradeUsd(-2000 * int256(USD));
        token.setMintsPaused(true);
        vm.prank(bob);
        vm.expectRevert(InverseToken.Paused.selector);
        token.mint(10 * USD, 0, bob);
    }

    // -------------------------------------------------------------------- redeem
    function test_instant_redeem_fees_exact() public {
        seed(1000 * USD);
        (uint256 gross, uint256 exitFee, uint256 lowCashFee, uint256 tradeCost, uint256 payout) =
            token.quoteRedeem(50e18);
        assertApproxEqAbs(gross, 50 * USD, 1);
        assertEq(exitFee, (gross * 10 + 9999) / 10000);
        assertEq(tradeCost, (gross * 5 + 9999) / 10000);
        assertGt(lowCashFee, 0, "sale takes cash below the 10% buffer");
        uint256 before = usdc.balanceOf(treasury);
        vm.prank(alice);
        uint256 got = token.redeem(50e18, payout, alice);
        assertEq(got, payout);
        assertEq(payout, gross - exitFee - lowCashFee - tradeCost);
        // the whole low-cash fee stays in the token; only the exit fee reaches the treasury
        assertEq(usdc.balanceOf(treasury) - before, exitFee);
    }

    function test_instant_redeem_needs_cash() public {
        seed(1000 * USD);
        vm.prank(alice);
        vm.expectRevert(InverseToken.InsufficientCash.selector);
        token.redeem(200e18, 0, alice);
    }

    function test_redeem_up_to_splits_and_queues() public {
        seed(1000 * USD);
        vm.prank(alice);
        (uint256 payout, uint256 redeemed, uint256 queued) = token.redeemUpTo(300e18, 0, alice);
        assertGt(payout, 0);
        assertGt(queued, 0);
        assertEq(redeemed + queued, 300e18);
        assertEq(token.queuedShares(), queued);
        assertEq(token.redeemRequest(0).owner, alice);
    }

    function test_redeem_up_to_queues_all_when_stale_or_frozen() public {
        seed(1000 * USD);
        core.setCoreTime(uint64(block.timestamp - 301));
        vm.prank(alice);
        (uint256 payout,, uint256 queued) = token.redeemUpTo(20e18, 0, alice);
        assertEq(payout, 0);
        assertEq(queued, 20e18);
        core.advance(1);
        vm.prank(agent);
        token.moveToSpot(1 * USD);
        vm.prank(alice);
        (payout,, queued) = token.redeemUpTo(20e18, 0, alice);
        assertEq(payout, 0, "frozen: no instant price");
        assertEq(queued, 20e18);
    }

    function test_redeem_up_to_for_gives_claim_to_seller() public {
        seed(1000 * USD);
        address router = makeAddr("router");
        vm.prank(alice);
        token.transfer(router, 300e18);
        vm.prank(router);
        (,, uint256 queued) = token.redeemUpToFor(300e18, 0, router, alice);
        assertGt(queued, 0);
        InverseToken.RedeemRequest memory r = token.redeemRequest(0);
        assertEq(r.owner, alice);
        assertEq(r.receiver, alice);
        vm.prank(router);
        vm.expectRevert(InverseToken.NotOwner.selector);
        token.cancelRedeem(0);
        uint256 before = token.balanceOf(alice);
        vm.prank(alice);
        token.cancelRedeem(0);
        assertEq(token.balanceOf(alice) - before, queued);
    }

    /// The last holders leave in one go: a remainder under $10 queues for the seller
    /// instead of being handed back as dust (19 Dec sim: holders left with under $10).
    function test_small_remainder_of_a_sale_queues_for_the_seller() public {
        seed(1000 * USD);
        address router = makeAddr("router");
        uint256 shares = token.balanceOf(alice);
        vm.prank(alice);
        token.transfer(router, shares);
        vm.prank(router);
        (, uint256 sold, uint256 queued) = token.redeemUpToFor(shares, 0, router, alice);
        assertEq(sold + queued, shares, "every share is sold now or queued");
        assertGt(queued, 0);
        assertEq(token.balanceOf(router), 0, "nothing stranded with the router");
        assertEq(token.redeemRequest(0).receiver, alice);
    }

    // --------------------------------------------------------------------- queue
    function test_queue_paid_after_agent_brings_cash_back() public {
        seed(1000 * USD);
        vm.prank(alice);
        uint256 id = token.requestRedeem(500e18, alice);
        assertEq(token.processRedemptions(5), 0, "no cash yet");
        vm.prank(agent);
        token.moveToSpot(500 * USD);
        settle();
        vm.prank(agent);
        token.bridgeToEvm(500 * USD);
        settle();
        uint256 nps = token.navPerShare();
        uint256 gross = uint256(500e18) * nps / 1e30;
        uint256 before = usdc.balanceOf(alice);
        assertEq(token.processRedemptions(5), 1);
        uint256 fees = (gross * 10 + 9999) / 10000 + (gross * 5 + 9999) / 10000;
        assertEq(usdc.balanceOf(alice) - before, gross - fees);
        assertTrue(token.redeemRequest(id).done);
        assertEq(token.queuedShares(), 0);
    }

    function test_queue_minimum_and_cancel() public {
        seed(1000 * USD);
        vm.prank(alice);
        vm.expectRevert();
        token.requestRedeem(5e18, alice);
        vm.prank(alice);
        uint256 id = token.requestRedeem(20e18, alice);
        vm.prank(bob);
        vm.expectRevert(InverseToken.NotOwner.selector);
        token.cancelRedeem(id);
        vm.prank(alice);
        token.cancelRedeem(id);
        vm.prank(alice);
        vm.expectRevert(InverseToken.AlreadyDone.selector);
        token.cancelRedeem(id);
    }

    function test_queue_spam_cannot_stall_processing() public {
        seed(1000 * USD);
        vm.prank(bob);
        token.mint(20 * USD, 0, bob);
        _pastQuickWindow();
        for (uint256 i = 0; i < 300; ++i) {
            vm.prank(bob);
            uint256 id = token.requestRedeem(11e18, bob);
            vm.prank(bob);
            token.cancelRedeem(id);
        }
        vm.prank(alice);
        token.requestRedeem(20e18, alice);
        uint256 paid;
        for (uint256 i = 0; i < 3 && paid == 0; ++i) {
            paid = token.processRedemptions(1);
        }
        assertEq(paid, 1, "real entry reached within three calls");
    }

    function test_queue_is_fifo() public {
        seed(1000 * USD);
        vm.prank(alice);
        token.requestRedeem(200e18, alice);
        vm.prank(alice);
        token.requestRedeem(20e18, bob);
        // About $99 of cash: the first entry ($200) cannot be paid, so the second waits.
        assertEq(token.processRedemptions(5), 0);
    }

    /// Audit 23 Dec, finding 6: a queue head whose receiver USDC blocks used to revert
    /// processRedemptions for everyone. Its payout is set aside now, and the queue moves on.
    function test_blocked_receiver_does_not_stall_the_queue() public {
        seed(1000 * USD);
        vm.prank(alice);
        token.requestRedeem(50e18, bob);
        vm.prank(alice);
        token.requestRedeem(20e18, alice);
        usdc.setBlocked(bob, true);
        uint256 navBefore = token.navPerShare();
        uint256 aliceBefore = usdc.balanceOf(alice);
        assertEq(token.processRedemptions(5), 2, "both paid, the blocked one set aside");
        assertGt(usdc.balanceOf(alice), aliceBefore);
        uint256 o = token.owed(bob);
        assertGt(o, 0);
        assertEq(token.owedTotal(), o);
        assertApproxEqRel(token.navPerShare(), navBefore, 1e15, "set-aside money is not NAV");
        vm.prank(bob);
        vm.expectRevert(); // still blocked: USDC refuses to deliver to bob
        token.claimOwed(bob);
        usdc.setBlocked(bob, false);
        vm.prank(bob);
        assertEq(token.claimOwed(bob), o);
        assertEq(token.owedTotal(), 0);
        vm.prank(bob);
        vm.expectRevert(InverseToken.Zero.selector);
        token.claimOwed(bob);
    }

    /// Audit 23 Dec, finding 3: mark pushed $100 -> $150 let $495 mint 989.505 shares.
    /// With the mark more than 3% from spot, mints and sales at NAV wait.
    function test_mark_far_from_spot_blocks_trades_at_nav() public {
        seed(1000 * USD);
        core.setPrices(150e18, 100e18);
        core.advance(1);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(InverseToken.MarkOffSpot.selector, 150e18, 100e18));
        token.mint(495 * USD, 0, bob);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(InverseToken.MarkOffSpot.selector, 150e18, 100e18));
        token.redeem(10e18, 0, alice);
        vm.expectRevert(abi.encodeWithSelector(InverseToken.MarkOffSpot.selector, 150e18, 100e18));
        token.processRedemptions(1);
        // The safe paths still take the order and price it later.
        vm.prank(bob);
        (uint256 got, uint256 qid) = token.mintOrQueue(495 * USD, 0, bob);
        assertEq(got, 0);
        assertEq(qid, 0, "queued");
        vm.prank(alice);
        (uint256 pay, uint256 sold, uint256 queued) = token.redeemUpTo(10e18, 0, alice);
        assertEq(pay + sold, 0);
        assertEq(queued, 10e18);
        // Within 3% the token trades normally.
        core.setPrices(102e18, 100e18);
        core.advance(1);
        vm.prank(alice);
        token.redeem(1e18, 0, alice);
    }

    // ------------------------------------------------------------------- breaker
    function test_breaker_trips_on_leverage_and_pauses_mints_only() public {
        seed(1000 * USD);
        vm.expectRevert(InverseToken.NotDue.selector);
        token.tripBreaker();
        core.setPrices(125e18, 125e18);
        token.tripBreaker();
        assertTrue(token.breakerTripped());
        vm.prank(bob);
        vm.expectRevert(InverseToken.Paused.selector);
        token.mint(10 * USD, 0, bob);
        vm.prank(alice);
        token.redeem(10e18, 0, alice);
        vm.expectRevert(InverseToken.NotDue.selector);
        token.clearBreaker();
        hedge();
        token.clearBreaker();
        assertFalse(token.breakerTripped());
    }

    function test_breaker_trips_on_stale() public {
        seed(1000 * USD);
        core.setCoreTime(uint64(block.timestamp - 301));
        token.tripBreaker();
        assertTrue(token.breakerTripped());
    }

    function test_breaker_trips_on_reader_revert() public {
        seed(1000 * USD);
        core.setBroken(true);
        token.tripBreaker();
        assertTrue(token.breakerTripped());
    }

    function test_breaker_trips_on_wrong_sign() public {
        seed(1000 * USD);
        vm.prank(agent);
        core.agentTradeUsd(2000 * int256(USD));
        token.tripBreaker();
        assertTrue(token.breakerTripped());
    }

    function test_breaker_waits_while_frozen() public {
        seed(1000 * USD);
        core.setPrices(125e18, 125e18);
        vm.prank(agent);
        token.moveToSpot(1 * USD);
        vm.expectRevert(InverseToken.Frozen.selector);
        token.tripBreaker();
    }

    // ------------------------------------------------------------------ tracking
    function test_tracking_gap_trips_breaker() public {
        seed(1000 * USD);
        core.applyFunding(-int256(10 * USD)); // -1% that the stock did not explain
        int256 gap = token.checkTracking();
        assertLt(gap, -50);
        assertTrue(token.breakerTripped());
    }

    /// Week simulation, 19 Dec 2026: at a flat price, holders selling out (one instantly with
    /// a low-cash fee, the rest through the queue) pushed the gap past -50 bp and tripped the
    /// breaker, because kept fees were taken out in dollars while the sellers took their part
    /// of them (-55 bp here). Counted per share, the gap is the hedge trade's own cost,
    /// modelled as 0.05% on the notional cut, net of the charges kept (-4 bp here).
    function test_tracking_gap_stays_flat_when_holders_leave() public {
        seed(300 * USD);
        vm.startPrank(bob);
        token.mint(290 * USD, 0, bob);
        vm.stopPrank();
        hedge();
        vm.startPrank(bob);
        token.mint(580 * USD, 0, bob);
        vm.stopPrank();
        hedge();
        vm.startPrank(bob);
        token.mint(1130 * USD, 0, bob);
        vm.stopPrank();
        hedge();
        _pastQuickWindow();
        // Flat price from here. Alice sells half at once: it drains cash, a low-cash fee is kept.
        uint256 half = token.balanceOf(alice) / 2;
        vm.prank(alice);
        token.redeem(half, 0, alice);
        uint256 b = token.balanceOf(bob);
        vm.prank(bob);
        token.requestRedeem(b, bob);
        // The agent cuts the short to what stays (paying 0.05% on the cut), brings the
        // queue's cash back and pays it.
        uint256 owed = _queuedGross();
        vm.prank(agent);
        core.agentTradeUsd(int256(owed));
        core.applyFunding(-int256(owed * 5 / 10000));
        vm.prank(agent);
        token.moveToSpot(owed + 1 * USD);
        settle();
        vm.prank(agent);
        token.bridgeToEvm(owed + 1 * USD);
        settle();
        token.processRedemptions(10);
        assertEq(token.queuedShares(), 0, "queue paid");
        int256 gap = token.trackingGapBps();
        assertLt(gap, 25, "inside the warning line");
        assertGt(gap, -25, "inside the warning line");
        token.checkTracking();
        assertFalse(token.breakerTripped());
    }

    function test_checkpoint_cannot_wipe_a_gap() public {
        seed(1000 * USD);
        uint256 cpBefore = token.checkpointNavPerShare();
        core.applyFunding(-int256(10 * USD));
        vm.prank(agent);
        core.agentTradeUsd(10 * int256(USD)); // back to 1x on the smaller NAV
        vm.prank(agent);
        token.checkpoint();
        assertTrue(token.breakerTripped());
        assertEq(token.checkpointNavPerShare(), cpBefore, "old checkpoint kept as evidence");
    }

    function test_checkpoint_only_at_one_x() public {
        seed(1000 * USD);
        core.setPrices(110e18, 110e18);
        vm.prank(agent);
        vm.expectRevert(InverseToken.NotDue.selector);
        token.checkpoint();
    }

    /// A $200 token cannot get within 1% ($2) with Hyperliquid's $10 minimum order, so
    /// the checkpoint also accepts a gap of up to $12; past that it still refuses.
    function test_small_token_checkpoints_within_twelve_dollars() public {
        seed(200 * USD);
        core.setPrices(105e18, 105e18); // short now ~$208 against NAV ~$188: $20 off
        vm.warp(block.timestamp + 60);
        core.advance(1);
        vm.prank(agent);
        vm.expectRevert(InverseToken.NotDue.selector);
        token.checkpoint();
        core.setPrices(1025e17, 1025e17); // short ~$203 against NAV ~$193: $10 off
        core.advance(1);
        assertGt(_lev(), 10100, "outside the 1% window");
        uint256 before = token.lastCheckpointAt();
        vm.prank(agent);
        token.checkpoint();
        assertGt(token.lastCheckpointAt(), before, "accepted under the $12 rule");
        assertEq(token.checkpointMarkPx(), 1025e17);
        core.setPrices(108e18, 108e18); // ~$32 off: too far
        core.advance(1);
        vm.prank(agent);
        vm.expectRevert(InverseToken.NotDue.selector);
        token.checkpoint();
    }

    /// No size floor on buys (as on LiquidV and Bounce): a token that has shrunk below its
    /// $200 seed still takes small buys, and sales stay open. Trades under Hyperliquid's
    /// $10 minimum simply wait in the runner until they add up.
    function test_small_token_still_takes_buys_and_sales() public {
        seed(200 * USD);
        hedge();
        core.setPrices(110e18, 110e18); // stock +10%: NAV falls to about $178
        core.advance(1);
        assertLt(token.totalAssetsUsd(), 200 * USD);
        vm.prank(bob);
        token.mint(2 * USD, 0, bob);
        vm.prank(alice);
        token.redeem(5e18, 0, alice);
    }

    function test_daily_reset_marked_after_21_utc() public {
        seed(1000 * USD);
        assertFalse(_rebalanceDue());
        vm.warp((block.timestamp / 1 days) * 1 days + 21 hours + 60);
        core.advance(1);
        assertTrue(_rebalanceDue(), "reset due after 21:00 UTC");
        vm.prank(agent);
        token.checkpoint();
        assertEq(token.lastResetDay(), block.timestamp / 1 days);
        assertFalse(_rebalanceDue());
    }

    // ---------------------------------------------------------------- governance
    function test_guardian_handover_is_two_step() public {
        token.proposeGuardian(bob);
        assertEq(token.guardian(), address(this));
        vm.prank(alice);
        vm.expectRevert(InverseToken.NotGuardian.selector);
        token.acceptGuardian();
        vm.prank(bob);
        token.acceptGuardian();
        assertEq(token.guardian(), bob);
    }

    function test_wind_down_sweeps_when_empty() public {
        seed(1000 * USD);
        vm.expectRevert(InverseToken.NotDue.selector);
        token.windDown();
        // Everyone leaves through the queue; agents close the short and bring cash home.
        uint256 all = token.balanceOf(alice);
        vm.prank(alice);
        token.requestRedeem(all, alice);
        int256 sz = core.size();
        vm.prank(agent);
        core.agentTrade(-sz);
        uint256 margin = core.perpCollateral();
        vm.prank(agent);
        token.moveToSpot(margin);
        settle();
        uint256 spot = core.spotUsdc();
        vm.prank(agent);
        token.bridgeToEvm(spot);
        settle();
        assertEq(token.processRedemptions(1), 1);
        token.windDown();
        assertTrue(token.woundDown());
        assertEq(usdc.balanceOf(address(token)), 0);
    }

    // ------------------------------------------------------- slow bridges
    /// A bridge that takes longer than the 5 s / 20 L1 block freeze. Before this fix the
    /// freeze ended while the money was still between chains, NAV read it as gone, and a
    /// buyer could mint below the true price (19 Dec sim: NAV up to 20% low).
    function test_slow_bridge_to_core_keeps_nav_and_stays_frozen() public {
        vm.prank(alice);
        token.commitSeed(1000 * USD);
        token.executeSeed();
        uint256 nav = token.totalAssetsUsd();
        core.setHoldTransfers(true);
        vm.prank(agent);
        token.bridgeToCore(500 * USD);
        settle(); // the fixed freeze is over, the money has not landed
        settle();
        assertEq(token.totalAssetsUsd(), nav, "money in flight still counted");
        assertTrue(token.isFrozen(), "frozen until it lands");
        vm.prank(bob);
        vm.expectRevert(InverseToken.Frozen.selector);
        token.mint(100 * USD, 0, bob);
        vm.startPrank(agent);
        vm.expectRevert(InverseToken.BridgeInFlight.selector);
        token.moveToPerp(1 * USD);
        vm.expectRevert(InverseToken.BridgeInFlight.selector);
        token.bridgeToCore(1 * USD);
        vm.stopPrank();
        core.setHoldTransfers(false);
        core.advance(1);
        assertEq(token.totalAssetsUsd(), nav, "landed: counted once");
        assertFalse(token.isFrozen());
        vm.prank(alice);
        token.redeem(1e18, 0, alice);
        assertEq(token.toCoreInFlightUsd(), 0, "cleared by the next sale");
        vm.prank(agent);
        token.moveToPerp(500 * USD);
    }

    function test_slow_bridge_to_evm_keeps_nav_and_stays_frozen() public {
        seed(1000 * USD);
        vm.prank(agent);
        token.moveToSpot(50 * USD);
        settle();
        uint256 nav = token.totalAssetsUsd();
        uint256 idle = token.idleUsd();
        core.setHoldTransfers(true);
        vm.prank(agent);
        token.bridgeToEvm(50 * USD);
        settle();
        settle();
        assertEq(token.totalAssetsUsd(), nav, "left Core, not on HyperEVM yet: still counted");
        assertTrue(token.isFrozen());
        vm.prank(alice);
        vm.expectRevert(InverseToken.Frozen.selector);
        token.redeem(1e18, 0, alice);
        core.setHoldTransfers(false);
        core.advance(1);
        assertEq(token.idleUsd(), idle + 50 * USD);
        assertEq(token.totalAssetsUsd(), nav);
        assertFalse(token.isFrozen());
        // A sale after it landed spends idle cash below the mark it was checked against:
        // the bridge is cleared first, so the token does not freeze again.
        vm.prank(alice);
        token.redeem(50e18, 0, alice);
        assertEq(token.toEvmInFlightUsd(), 0);
        assertFalse(token.isFrozen());
    }

    /// Someone gifts USDC to the Core account while a bridge is slow. That can only make
    /// NAV read low by the gift (the gifter's loss), never high.
    function test_gift_during_slow_bridge_never_raises_nav() public {
        vm.prank(alice);
        token.commitSeed(1000 * USD);
        token.executeSeed();
        uint256 nav = token.totalAssetsUsd();
        core.setHoldTransfers(true);
        vm.prank(agent);
        token.bridgeToCore(500 * USD);
        settle();
        core.giftSpot(100 * USD);
        assertLe(token.totalAssetsUsd(), nav + 100 * USD);
        assertGe(token.totalAssetsUsd(), nav);
        assertTrue(token.isFrozen(), "a gift smaller than the bridge does not end the freeze");
        core.giftSpot(400 * USD);
        assertFalse(token.isFrozen(), "gift as big as the bridge ends it, at the gifter's cost");
        assertEq(token.totalAssetsUsd(), nav, "the gift stands in for the bridge: NAV reads low by the gift, the gifter's loss");
    }

    /// Asking for more than spot holds reverts here instead of failing silently on
    /// Core and freezing the token. A send Core drops anyway is noticed only after
    /// the 2-minute slow-bridge wait, not at the end of the fixed freeze.
    function test_bridge_core_drops_is_written_off_after_an_hour() public {
        seed(1000 * USD);
        uint256 nav = token.totalAssetsUsd();
        vm.prank(agent);
        vm.expectRevert(InverseToken.InsufficientCash.selector);
        token.bridgeToEvm(5000 * USD);
        assertEq(core.failedActions(), 0, "never sent to Core");
        assertFalse(token.isFrozen(), "no freeze for a send that never happened");
        vm.prank(agent);
        token.moveToSpot(50 * USD);
        settle();
        core.setDropSendAsset(true);
        vm.prank(agent);
        token.bridgeToEvm(50 * USD);
        assertEq(core.failedActions(), 1);
        settle();
        assertTrue(token.isFrozen(), "a slow bridge may not have debited spot yet");
        vm.warp(block.timestamp + 2 minutes);
        core.advance(1);
        assertFalse(token.isFrozen(), "dropped send noticed after the wait");
        assertEq(token.totalAssetsUsd(), nav, "nothing counted twice");
        vm.prank(agent);
        token.moveToSpot(1 * USD); // the next move clears the record of it
        assertEq(token.toEvmInFlightUsd(), 0);
    }

    /// A bridge to Core that never lands is written off: NAV stops counting it.
    function test_lost_bridge_to_core_written_off_drops_nav() public {
        vm.prank(alice);
        token.commitSeed(1000 * USD);
        token.executeSeed();
        uint256 nav = token.totalAssetsUsd();
        core.setHoldTransfers(true);
        vm.prank(agent);
        token.bridgeToCore(500 * USD);
        vm.warp(block.timestamp + 1 hours);
        core.advance(21);
        assertTrue(token.isFrozen());
        token.writeOffBridge();
        assertEq(token.totalAssetsUsd(), nav - 500 * USD);
        assertFalse(token.isFrozen());
    }

    // ------------------------------------------------------- buy queue (forward pricing)
    function _queuedBuyDuringTransfer(uint256 usd, uint256 minShares) internal returns (uint256 id, uint256 nav) {
        seed(1000 * USD);
        nav = token.totalAssetsUsd();
        core.setHoldTransfers(true);
        vm.prank(agent);
        token.moveToSpot(50 * USD);
        settle();
        vm.prank(agent);
        token.bridgeToEvm(50 * USD);
        settle();
        assertTrue(token.isFrozen());
        uint256 shares;
        vm.prank(bob);
        (shares, id) = token.mintOrQueue(usd, minShares, bob);
        assertEq(shares, 0, "no shares while money is moving");
    }

    /// A buy placed while money is moving waits and fills at the NAV once it lands.
    function test_buy_during_transfer_waits_and_fills_at_the_settled_price() public {
        (uint256 id, uint256 nav) = _queuedBuyDuringTransfer(100 * USD, 0);
        assertEq(id, 0);
        assertEq(token.queuedMintUsd(), 100 * USD);
        assertEq(token.totalAssetsUsd(), nav, "queued cash is not in NAV");
        assertTrue(token.isFrozen(), "queued cash does not look like the bridge landing");
        vm.expectRevert(InverseToken.Frozen.selector);
        token.processMints(10);
        core.setHoldTransfers(false);
        core.advance(1);
        uint256 px = token.navPerShare();
        assertEq(token.processMints(10), 1);
        uint256 expected = (100 * USD - 50_000) * 1e30 / px; // 0.05% trade cost
        assertEq(token.balanceOf(bob), expected, "filled at the NAV after landing");
        assertEq(token.queuedMintUsd(), 0);
        assertEq(token.mintQueueHead(), 1);
        assertGe(token.navPerShare(), px, "other holders never lose");
        assertApproxEqRel(token.navPerShare(), px, 1e14, "only the 0.05% trade cost stays in the token");
    }

    function test_mint_or_queue_mints_at_once_when_nothing_is_moving() public {
        seed(1000 * USD);
        vm.prank(bob);
        (uint256 shares, uint256 id) = token.mintOrQueue(100 * USD, 0, bob);
        assertGt(shares, 0);
        assertEq(id, type(uint256).max);
        assertEq(token.mintQueueLength(), 0);
    }

    function test_queued_buy_below_its_minimum_is_refunded() public {
        _queuedBuyDuringTransfer(100 * USD, type(uint256).max);
        uint256 cash = usdc.balanceOf(bob);
        core.setHoldTransfers(false);
        core.advance(1);
        assertEq(token.processMints(10), 0);
        assertEq(usdc.balanceOf(bob), cash + 100 * USD);
        assertEq(token.balanceOf(bob), 0);
        assertEq(token.queuedMintUsd(), 0);
    }

    function test_queued_buy_is_refunded_if_mints_pause() public {
        _queuedBuyDuringTransfer(100 * USD, 0);
        token.setMintsPaused(true);
        uint256 cash = usdc.balanceOf(bob);
        core.setHoldTransfers(false);
        core.advance(1);
        token.processMints(10);
        assertEq(usdc.balanceOf(bob), cash + 100 * USD);
    }

    function test_later_buys_wait_behind_queued_ones() public {
        _queuedBuyDuringTransfer(100 * USD, 0);
        core.setHoldTransfers(false);
        core.advance(1);
        assertFalse(token.isFrozen());
        vm.prank(alice);
        (uint256 shares, uint256 id) = token.mintOrQueue(50 * USD, 0, alice);
        assertEq(shares, 0, "first come, first filled");
        assertEq(id, 1);
        assertEq(token.processMints(10), 2);
        assertGt(token.balanceOf(bob), 0);
    }

    function test_cancel_a_queued_buy_after_an_hour() public {
        (uint256 id,) = _queuedBuyDuringTransfer(100 * USD, 0);
        vm.prank(bob);
        vm.expectRevert(InverseToken.NotDue.selector);
        token.cancelMint(id);
        vm.warp(block.timestamp + 1 hours);
        vm.prank(alice);
        vm.expectRevert(InverseToken.NotOwner.selector);
        token.cancelMint(id);
        uint256 cash = usdc.balanceOf(bob);
        vm.prank(bob);
        token.cancelMint(id);
        assertEq(usdc.balanceOf(bob), cash + 100 * USD);
        assertEq(token.queuedMintUsd(), 0);
        vm.prank(bob);
        vm.expectRevert(InverseToken.AlreadyDone.selector);
        token.cancelMint(id);
    }

    function test_queued_buys_under_ten_dollars_are_refused() public {
        seed(1000 * USD);
        vm.prank(agent);
        token.moveToSpot(5 * USD);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(InverseToken.QueueTooSmall.selector, 5 * USD));
        token.mintOrQueue(5 * USD, 0, bob);
    }

    // ------------------------------------------------------- low-cash fee (20 Dec)
    /// Free while a sale leaves at least half the 10% cash target (19 Dec sim: 8 in 10
    /// sales paid some fee because it started at the target itself).
    function test_low_cash_fee_is_free_until_half_the_cash_target() public {
        seed(1000 * USD); // about $99 cash, target $99, half $49.50
        uint256 nps = token.navPerShare();
        (,, uint256 low,,) = token.quoteRedeem(uint256(40e6) * 1e30 / nps);
        assertEq(low, 0, "leaves $59 of cash: no fee");
        (,, low,,) = token.quoteRedeem(uint256(80e6) * 1e30 / nps);
        assertGt(low, 0, "leaves $19: a fee");
        (,, uint256 lowMore,,) = token.quoteRedeem(uint256(95e6) * 1e30 / nps);
        assertGt(lowMore * 80, low * 95, "rises as the cash empties");
    }

    /// A big sale through redeemUpTo: paid now from cash above half the target with no
    /// low-cash fee, the rest queued at the 0.15% queue charges.
    function test_big_sale_pays_free_cash_now_and_queues_the_rest() public {
        seed(1000 * USD);
        uint256 shares = token.balanceOf(alice) / 2;
        uint256 nps = token.navPerShare();
        uint256 before = usdc.balanceOf(alice);
        vm.prank(alice);
        (uint256 payout, uint256 sold, uint256 queued) = token.redeemUpTo(shares, 0, alice);
        assertGt(sold, 0);
        assertGt(queued, 0);
        assertEq(sold + queued, shares);
        uint256 gross = sold * nps / 1e30;
        uint256 fees = (gross * 10 + 9999) / 10000 + (gross * 5 + 9999) / 10000;
        assertApproxEqAbs(payout, gross - fees, 2, "exit fee and trade cost only, no low-cash fee");
        assertEq(usdc.balanceOf(alice) - before, payout);
        assertGe(token.idleUsd() * 2 + 2, token.totalAssetsUsd() / 10, "half the cash target is left");
    }

    /// The last few dollars of a sale queue instead of coming back to the seller as dust.
    function test_remainder_under_ten_dollars_queues() public {
        seed(1000 * USD);
        uint256 nps = token.navPerShare();
        uint256 half = token.totalAssetsUsd() / 20;
        uint256 free = token.idleUsd() - half;
        // just over what cash pays at once: the remainder is about $4
        uint256 shares = (free + 3 * USD) * 1e30 / nps;
        vm.prank(alice);
        (, uint256 sold, uint256 queued) = token.redeemUpTo(shares, 0, alice);
        assertEq(sold + queued, shares);
        assertGt(queued, 1e18);
        assertLt(queued * nps / 1e30, 10 * USD, "under the $10 queue minimum, queued all the same");
    }

    // ------------------------------------------------- PR #9/#10 review fixes
    /// F1: windDown must not sweep a queued buyer's cash to the treasury.
    function test_wind_down_refuses_while_a_buy_is_queued() public {
        (uint256 id,) = _queuedBuyDuringTransfer(100 * USD, 0);
        core.setHoldTransfers(false);
        core.advance(1);
        // Everyone leaves; the queued buy is never processed.
        uint256 all = token.balanceOf(alice);
        vm.prank(alice);
        token.requestRedeem(all, alice);
        int256 sz = core.size();
        vm.prank(agent);
        core.agentTrade(-sz);
        uint256 margin = core.perpCollateral();
        vm.prank(agent);
        token.moveToSpot(margin);
        settle();
        uint256 spot = core.spotUsdc();
        vm.prank(agent);
        token.bridgeToEvm(spot);
        settle();
        assertEq(token.processRedemptions(1), 1);
        assertEq(token.totalSupply(), 0);
        assertEq(token.queuedMintUsd(), 100 * USD);
        uint256 treasuryBefore = usdc.balanceOf(treasury);
        vm.expectRevert(InverseToken.NotDue.selector);
        token.windDown();
        assertEq(usdc.balanceOf(treasury), treasuryBefore, "queued cash not swept");
        // The buyer takes their cash back, then wind-down can sweep what is left.
        vm.warp(block.timestamp + 1 hours);
        core.advance(1);
        uint256 bobBefore = usdc.balanceOf(bob);
        vm.prank(bob);
        token.cancelMint(id);
        assertEq(usdc.balanceOf(bob) - bobBefore, 100 * USD, "buyer refunded in full");
        token.windDown();
        assertTrue(token.woundDown());
    }

    /// F2: a gift to idle cash before Core debits spot must not lift the freeze.
    function test_gift_to_idle_before_spot_debit_stays_frozen() public {
        seed(1000 * USD);
        vm.prank(agent);
        token.moveToSpot(50 * USD);
        settle();
        uint256 nav = token.totalAssetsUsd();
        core.setHoldSendDebit(true);
        vm.prank(agent);
        token.bridgeToEvm(50 * USD);
        settle();
        settle();
        vm.prank(bob);
        usdc.transfer(address(token), 50 * USD); // gift as big as the bridge
        assertTrue(token.isFrozen(), "gift does not stand in for the bridge");
        vm.prank(bob);
        vm.expectRevert(InverseToken.Frozen.selector);
        token.mint(100 * USD, 0, bob);
        // Core runs the send: spot debits, money arrives, freeze lifts, gift counted once.
        core.setHoldSendDebit(false);
        core.advance(1);
        assertFalse(token.isFrozen());
        assertEq(token.totalAssetsUsd(), nav + 50 * USD, "gift counted once, bridge counted once");
    }

    /// PR #9: kept closing fees from a multi-entry batch are credited against the
    /// shares left after the batch, not the shrinking supply entry by entry.
    function _batchKeptFees(uint256 entries, uint256 eachShares) internal {
        seed(1000 * USD);
        for (uint256 i = 0; i < entries; ++i) {
            vm.prank(alice);
            token.requestRedeem(eachShares, alice);
        }
        int256 sz = core.size();
        vm.prank(agent);
        core.agentTrade(-sz);
        uint256 margin = core.perpCollateral();
        vm.prank(agent);
        token.moveToSpot(margin);
        settle();
        uint256 spot = core.spotUsdc();
        vm.prank(agent);
        token.bridgeToEvm(spot);
        settle();
        uint256 navShare = token.navPerShare();
        uint256 gross = eachShares * navShare / 1e30;
        uint256 closingEach = (gross * 5 + 9999) / 10000;
        uint256 left = token.totalSupply() - entries * eachShares;
        uint256 expected = token.keptFeesPerShare() + (closingEach * entries) * 1e30 / left;
        assertEq(token.processRedemptions(entries), entries);
        assertEq(token.totalSupply(), left);
        assertEq(token.keptFeesPerShare(), expected, "batch closing fees over final supply");
    }

    function test_batch_redemptions_kept_fees_five_entries() public {
        _batchKeptFees(5, 180e18); // 900 of 990 shares leave in one batch
    }

    function test_batch_redemptions_kept_fees_near_empty() public {
        _batchKeptFees(5, 196e18); // 980 of 990 leave; 10 shares carry the kept fees
    }
    // ------------------------------------------------------------- quick resale
    event QuickExemptSet(address indexed account, bool exempt);

    /// Seeded, past the window, and bob holds $20 of shares he bought just now.
    function _quickSetup() internal returns (uint256 shares) {
        seed(1000 * USD);
        _pastQuickWindow();
        vm.prank(bob);
        shares = token.mint(20 * USD, 0, bob);
    }

    /// Dollars kept in the token by one instant sale.
    function _keptOnSale(address who, uint256 shares) internal returns (uint256 kept) {
        uint256 before = token.keptFeesPerShare();
        vm.prank(who);
        token.redeem(shares, 0, who);
        kept = (token.keptFeesPerShare() - before) * token.totalSupply() / 1e30;
    }

    function _usd(uint256 shares) internal view returns (uint256) {
        return shares * token.navPerShare() / 1e30;
    }

    function test_seed_shares_are_not_fresh() public {
        seed(1000 * USD);
        assertEq(token.quickSharesOf(alice), 0);
    }

    function test_fresh_shares_sold_at_once_pay_quarter_percent_more_kept_in_token() public {
        uint256 shares = _quickSetup();
        assertEq(token.quickSharesOf(bob), shares);
        uint256 gross = _usd(shares / 2);
        // 0.05% trade cost + 0.25% quick-resale charge, all kept for the holders who stay
        assertApproxEqAbs(_keptOnSale(bob, shares / 2), gross * 30 / 10000, 2);
    }

    function test_no_quick_charge_after_15_minutes() public {
        uint256 shares = _quickSetup();
        _pastQuickWindow();
        assertEq(token.quickSharesOf(bob), 0);
        assertApproxEqAbs(_keptOnSale(bob, shares / 2), _usd(shares / 2) * 5 / 10000, 2);
    }

    function test_only_the_fresh_part_of_a_sale_pays() public {
        uint256 old = _quickSetup();
        _pastQuickWindow();
        vm.prank(bob);
        uint256 fresh = token.mint(10 * USD, 0, bob);
        // selling everything: 0.05% on all of it, 0.25% on the fresh part only
        uint256 kept = _keptOnSale(bob, old + fresh);
        assertApproxEqAbs(kept, _usd(old + fresh) * 5 / 10000 + _usd(fresh) * 25 / 10000, 3);
    }

    function test_moving_fresh_shares_to_a_new_address_keeps_them_fresh() public {
        uint256 shares = _quickSetup();
        address other = makeAddr("other");
        vm.prank(bob);
        token.transfer(other, shares);
        assertEq(token.quickSharesOf(other), shares);
        assertEq(token.quickSharesOf(bob), 0);
        assertApproxEqAbs(_keptOnSale(other, shares / 2), _usd(shares / 2) * 30 / 10000, 2);
    }

    function test_zero_or_small_transfers_cannot_charge_a_holder() public {
        uint256 held = _quickSetup();
        _pastQuickWindow(); // bob's shares are old now
        address griefer = makeAddr("griefer");
        usdc.mint(griefer, 10 * USD);
        vm.startPrank(griefer);
        usdc.approve(address(token), type(uint256).max);
        token.mint(5 * USD, 0, griefer);
        token.transfer(bob, 0); // a zero transfer moves no fresh shares
        vm.stopPrank();
        vm.prank(makeAddr("anyone"));
        token.transferFrom(griefer, bob, 0); // nor does one sent with no allowance
        assertEq(token.quickSharesOf(bob), 0);
        // one fresh share makes one share fresh, not bob's whole balance
        vm.prank(griefer);
        token.transfer(bob, 1e18);
        assertEq(token.quickSharesOf(bob), 1e18);
        uint256 kept = _keptOnSale(bob, held + 1e18);
        assertApproxEqAbs(kept, _usd(held + 1e18) * 5 / 10000 + _usd(1e18) * 25 / 10000, 3);
    }

    /// Known limit, accepted by the owner on 20 Dec 2026: a holder's recent shares stay fresh until
    /// 15 minutes after the last fresh shares they received, so a tiny fresh transfer just before the
    /// window ends keeps them fresh longer. Old shares are never caught, and the most the holder pays
    /// is the 0.25% on the recent shares; the sender gains nothing.
    function test_known_limit_a_tiny_fresh_transfer_extends_recent_shares() public {
        uint256 recent = _quickSetup();
        address griefer = makeAddr("griefer");
        usdc.mint(griefer, 10 * USD);
        vm.startPrank(griefer);
        usdc.approve(address(token), type(uint256).max);
        token.mint(5 * USD, 0, griefer);
        vm.stopPrank();
        vm.warp(block.timestamp + 14 minutes);
        vm.prank(griefer);
        token.transfer(bob, 1); // one wei of fresh shares
        vm.warp(block.timestamp + 6 minutes); // 20 minutes after bob's buy
        assertEq(token.quickSharesOf(bob), recent + 1);
        vm.warp(block.timestamp + 9 minutes); // 15 minutes after the tiny transfer
        assertEq(token.quickSharesOf(bob), 0);
    }

    function test_fresh_shares_cannot_skip_the_charge_through_the_queue() public {
        uint256 shares = _quickSetup();
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(InverseToken.FreshShares.selector, shares));
        token.requestRedeem(shares, bob);
        // redeemUpTo queues the whole sale while the price is stale: refused while fresh, too
        core.setCoreTime(uint64(block.timestamp - 301));
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(InverseToken.FreshShares.selector, shares));
        token.redeemUpTo(shares, 0, bob);
        core.advance(1);
        // when cash pays part at once, the fresh shares go first (with the charge) and only
        // old shares queue, so that sale goes through
        vm.prank(alice);
        uint256 fresh = token.mint(50 * USD, 0, alice);
        uint256 all = token.balanceOf(alice);
        vm.prank(alice);
        (, uint256 sold, uint256 queued) = token.redeemUpTo(all, 0, alice);
        assertGe(sold, fresh);
        assertGt(queued, 0);
        // after 15 minutes the queue is open again
        _pastQuickWindow();
        vm.prank(bob);
        token.requestRedeem(shares, bob);
    }

    function test_exemption_is_guardian_only_public_and_logged() public {
        address router = makeAddr("router");
        vm.prank(bob);
        vm.expectRevert(InverseToken.NotGuardian.selector);
        token.setQuickExempt(router, true);
        vm.expectEmit(true, false, false, true);
        emit QuickExemptSet(router, true);
        token.setQuickExempt(router, true);
        assertTrue(token.quickExempt(router));
    }

    function test_exempt_router_neither_pays_nor_passes_fresh_shares_on() public {
        address router = makeAddr("router");
        token.setQuickExempt(router, true);
        uint256 shares = _quickSetup();
        vm.prank(bob);
        token.transfer(router, shares);
        assertEq(token.quickSharesOf(router), 0);
        assertApproxEqAbs(_keptOnSale(router, shares / 4), _usd(shares / 4) * 5 / 10000, 2);
        address seller = makeAddr("seller");
        vm.prank(router);
        token.transfer(seller, shares / 4);
        assertEq(token.quickSharesOf(seller), 0);
    }
}
