// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ZapFixture} from "./ZapRouter.t.sol";
import {FundingLeague, IZapOut} from "../contracts/FundingLeague.sol";
import {BasketFactory} from "../contracts/BasketFactory.sol";
import {BasketVault} from "../contracts/BasketVault.sol";

/// The Funding League on real baskets, sold through the real ZapRouter into mock pools.
contract FundingLeagueTest is ZapFixture {
    FundingLeague league;
    BasketVault v2;
    address keeper = makeAddr("keeper");
    address season = makeAddr("season");
    address tolu = makeAddr("tolu");
    address ada = makeAddr("ada");
    uint64 genesis;

    function setUp() public override {
        super.setUp();
        genesis = uint64(block.timestamp + 1 days);
        league = new FundingLeague(address(this), usdg, address(factory), IZapOut(address(zap)), genesis, 1_400, keeper, treasury, season);
        // a second basket of the same stocks, 50/25/25, made by ada with dollars
        BasketFactory.NewBasket memory p;
        p.name = "Tilted";
        p.symbol = "TILT";
        p.thesis = "Same three stocks, but leaning hard on the first: a test basket for the League.";
        p.tokens = v.tokens();
        p.weightsBps = new uint16[](3);
        (p.weightsBps[0], p.weightsBps[1], p.weightsBps[2]) = (5000, 2500, 2500);
        p.seedAmounts = new uint256[](3);
        usdg.mint(ada, 10_000e6);
        vm.startPrank(ada);
        usdg.approve(address(zap), type(uint256).max);
        v2 = BasketVault(zap.zapCreate(p, 50e6, all1(), 1));
        vm.stopPrank();
        // shares for the players: kemi and tolu buy the first basket, ada holds the second
        uint256[] memory s = split();
        vm.prank(kemi);
        zap.zapIn(address(v), 2_000e6, s, all1(), 1, kemi);
        usdg.mint(tolu, 10_000e6);
        vm.startPrank(tolu);
        usdg.approve(address(zap), type(uint256).max);
        zap.zapIn(address(v), 1_000e6, s, all1(), 1, tolu);
        vm.stopPrank();
        address[3] memory who = [kemi, tolu, ada];
        for (uint256 i; i < 3; ++i) {
            vm.startPrank(who[i]);
            v.approve(address(league), type(uint256).max);
            v2.approve(address(league), type(uint256).max);
            vm.stopPrank();
        }
    }

    function stakeAs(address who, BasketVault b, uint256 shares) internal returns (uint256 id) {
        vm.prank(who);
        id = league.stake(address(b), shares);
    }

    function toRound(uint32 r) internal {
        vm.warp(league.roundStart(r) + 1);
    }

    function sellAll(uint32 r) internal {
        address[] memory bs = new address[](league.leagueBasketCount());
        uint256[] memory mins = new uint256[](bs.length);
        uint16[][] memory f = new uint16[][](bs.length);
        for (uint256 i; i < bs.length; ++i) {
            bs[i] = league.leagueBaskets(i);
            f[i] = all1();
        }
        vm.prank(keeper);
        league.sellPots(r, bs, mins, f);
    }

    /// The keeper submits, the challenge window passes, anyone finalizes.
    function settleAndFinalize(uint32 r, uint256[] memory prizes, bytes32 h) internal {
        vm.prank(keeper);
        league.settle(r, prizes, h);
        vm.warp(block.timestamp + league.CHALLENGE_WINDOW());
        league.finalizeRound(r);
    }

    // ------------------------------------------------------------------ the week
    function test_a_stake_counts_from_the_next_round() public {
        toRound(1);
        uint256 id = stakeAs(kemi, v, 50e18);
        (,,,, uint32 start,) = league.positions(id);
        assertEq(start, 2, "joins round 2");
        // round 1 ends: nothing counted, so no pot
        vm.warp(league.roundEnd(1) + 1);
        assertEq(league.potShares(address(v), 1), 0);
    }

    function test_a_full_round_pays_funding_into_a_pot_that_goes_to_the_winner() public {
        toRound(1);
        uint256 k = stakeAs(kemi, v, 60e18);
        uint256 t = stakeAs(tolu, v, 30e18);
        uint256 a = stakeAs(ada, v2, 4e18);
        toRound(2);
        vm.warp(league.roundEnd(2) + 1);
        // pot: 0.14% of 90 shares of v, and of 4 shares of v2
        assertEq(league.potShares(address(v), 2), 90e18 * 1400 / 1e6);
        vm.prank(keeper);
        league.voidRound(1); // nothing counted in round 1
        sellAll(2);
        uint256 pot = league.potUsdOf(2);
        assertGt(pot, 1e6, "about $1.25 of funding");
        // the engine says v won everything after the 10% take
        uint256[] memory prizes = new uint256[](2);
        uint256 take = pot * 1000 / 10_000;
        prizes[league.leagueBaskets(0) == address(v) ? 0 : 1] = pot - take;
        uint256 creatorBefore = usdg.balanceOf(creator);
        vm.prank(keeper);
        league.settle(2, prizes, keccak256("inputs"));
        assertEq(usdg.balanceOf(creator), creatorBefore, "nothing pays during the challenge window");
        vm.expectRevert(abi.encodeWithSelector(FundingLeague.ChallengeOpen.selector, uint32(2)));
        league.finalizeRound(2);
        vm.warp(block.timestamp + 1 days);
        league.finalizeRound(2);
        assertEq(usdg.balanceOf(creator) - creatorBefore, (pot - take) * 500 / 10_000, "creator gets 5% of the prize");
        // kemi staked 2/3 of v: 2/3 of the stakers' prize; tolu 1/3; ada (v2, lost) nothing
        vm.prank(kemi);
        uint256 gotK = league.claim(k);
        vm.prank(tolu);
        uint256 gotT = league.claim(t);
        vm.prank(ada);
        uint256 gotA = league.claim(a);
        uint256 stakersPrize = (pot - take) - (pot - take) * 500 / 10_000;
        assertApproxEqAbs(gotK, stakersPrize * 2 / 3, 2);
        assertApproxEqAbs(gotT, stakersPrize / 3, 2);
        assertEq(gotA, 0);
        // and the funding came out of their stake
        (, uint256 leftK) = league.claimable(k);
        assertEq(leftK, 60e18 - 60e18 * 1400 / 1e6);
    }

    function test_conservation_is_enforced() public {
        toRound(1);
        stakeAs(kemi, v, 60e18);
        stakeAs(ada, v2, 4e18);
        vm.warp(league.roundEnd(2) + 1);
        vm.prank(keeper);
        vm.expectRevert(abi.encodeWithSelector(FundingLeague.WrongRound.selector, 2));
        league.settle(2, new uint256[](2), 0); // round 1 isn't finalized yet
        vm.prank(keeper);
        league.voidRound(1);
        uint256[] memory prizes = new uint256[](2);
        address first = league.leagueBaskets(0);
        vm.prank(keeper);
        vm.expectRevert(abi.encodeWithSelector(FundingLeague.PotNotSold.selector, first));
        league.settle(2, prizes, 0);
        sellAll(2);
        uint256 pot = league.potUsdOf(2);
        prizes[0] = pot; // ignores the take: more than allowed
        vm.prank(keeper);
        vm.expectRevert(FundingLeague.BadPrizes.selector);
        league.settle(2, prizes, 0);
        vm.prank(kemi);
        vm.expectRevert(FundingLeague.NotKeeper.selector);
        league.settle(2, prizes, 0);
    }

    function test_leaving_forfeits_to_the_others_and_stops_funding() public {
        toRound(1);
        uint256 k = stakeAs(kemi, v, 60e18);
        stakeAs(tolu, v, 30e18);
        // kemi leaves halfway through round 2
        vm.warp(league.roundStart(2) + 3.5 days);
        uint256 before = v.balanceOf(kemi);
        vm.prank(kemi);
        (uint256 back,) = league.unstake(k);
        assertEq(v.balanceOf(kemi) - before, back);
        assertApproxEqRel(back, 60e18 - 60e18 * 700 / 1e6, 1e14, "half a round of funding");
        // round 2: only tolu's 30 count for prizes; kemi's funding still went to the pot
        vm.warp(league.roundEnd(2) + 1);
        assertEq(league.eligible(address(v), 2), 30e18);
        assertApproxEqRel(league.potShares(address(v), 2), 30e18 * 1400 / 1e6 + 60e18 * 700 / 1e6, 1e14);
    }

    function test_anyone_can_void_a_round_the_keeper_missed_and_nobody_pays_for_it() public {
        toRound(1);
        uint256 k = stakeAs(kemi, v, 60e18);
        vm.warp(league.roundEnd(2) + 1);
        vm.prank(keeper);
        league.voidRound(1);
        vm.prank(tolu);
        vm.expectRevert(abi.encodeWithSelector(FundingLeague.TooEarlyToVoid.selector, 2));
        league.voidRound(2);
        vm.warp(league.roundEnd(2) + 3 days);
        vm.prank(tolu);
        league.voidRound(2);
        (uint256 usdOwed, uint256 left) = league.claimable(k);
        assertEq(usdOwed, 0);
        assertEq(left, 60e18, "a void round charges nothing");
    }

    function test_pots_sold_then_voided_still_charge_and_roll_the_dollars() public {
        toRound(1);
        uint256 k = stakeAs(kemi, v, 60e18);
        vm.warp(league.roundEnd(2) + 1);
        vm.prank(keeper);
        league.voidRound(1);
        sellAll(2);
        uint256 pot = league.potUsdOf(2);
        vm.warp(league.roundEnd(2) + 3 days);
        league.voidRound(2);
        assertEq(league.potUsdOf(3), pot, "the dollars roll into round 3's pot");
        (, uint256 left) = league.claimable(k);
        assertEq(left, 60e18 - 60e18 * 1400 / 1e6, "the sold funding is charged");
    }

    /// Many rounds, joins and leaves: everyone can always take their shares out; the League never runs short.
    function test_everyone_always_gets_out() public {
        toRound(1);
        uint256[] memory ids = new uint256[](4);
        ids[0] = stakeAs(kemi, v, 40e18);
        ids[1] = stakeAs(tolu, v, 25e18);
        ids[2] = stakeAs(ada, v2, 3e18);
        for (uint32 r = 1; r <= 6; ++r) {
            vm.warp(league.roundEnd(r) + 1);
            if (r == 3) ids[3] = stakeAs(kemi, v, 10e18); // joins round 5 (rounds 4 and 5 run late)
            if (r == 1) {
                vm.prank(keeper);
                league.voidRound(r);
                continue;
            }
            sellAll(r);
            uint256 pot = league.potUsdOf(r);
            uint256[] memory prizes = new uint256[](2);
            uint256 take = pot * 1000 / 10_000;
            prizes[r % 2] = pot - take; // alternate winners
            if (league.eligible(league.leagueBaskets(r % 2), r) == 0) prizes[r % 2] = 0;
            if (prizes[r % 2] == 0) {
                vm.prank(keeper);
                league.voidRound(r);
                continue;
            }
            settleAndFinalize(r, prizes, bytes32(uint256(r)));
            if (r == 4) {
                vm.prank(tolu);
                league.unstake(ids[1]);
                ids[1] = 0;
            }
        }
        address[4] memory owner = [kemi, tolu, ada, kemi];
        for (uint256 i; i < 4; ++i) {
            if (ids[i] == 0) continue;
            vm.prank(owner[i]);
            league.unstake(ids[i]);
        }
        // what stays is round 7's pot (the leavers' funding for the day of it the challenge windows
        // ran into) plus dust (funding rounds up), never less than zero
        assertLt(v.balanceOf(address(league)), league.potShares(address(v), 7) + 1e12);
        assertLt(v2.balanceOf(address(league)), league.potShares(address(v2), 7) + 1e12);
        assertGe(v.balanceOf(address(league)), league.potShares(address(v), 7));
        assertLt(usdg.balanceOf(address(league)), 10, "prizes all paid out");
    }

    function test_dust_cant_stake_and_empty_baskets_can_be_pruned() public {
        toRound(1);
        vm.prank(kemi);
        vm.expectRevert(FundingLeague.ZeroAmount.selector);
        league.stake(address(v), 0.5e18); // under the 1-share minimum
        uint256 id = stakeAs(ada, v2, 2e18);
        // still staked: can't prune
        vm.expectRevert(FundingLeague.BadPrizes.selector);
        league.prune(address(v2));
        vm.prank(ada);
        league.unstake(id); // left before it counted: nothing owed anywhere
        league.prune(address(v2));
        assertEq(league.leagueBasketCount(), 0);
        stakeAs(ada, v2, 2e18); // staking again puts it back
        assertEq(league.leagueBasketCount(), 1);
    }

    /// Audit 23 Dec, finding 2: the keeper could sell a pot for nothing (minUsdOut 0). The League now
    /// never sells under 90% of the pot's value at the price adapter.
    function test_a_pot_never_sells_under_ninety_percent() public {
        toRound(1);
        stakeAs(kemi, v, 60e18);
        vm.warp(league.roundEnd(2) + 1);
        vm.prank(keeper);
        league.voidRound(1);
        uint256 sh = league.potShares(address(v), 2);
        uint256[] memory amts = v.previewRedeem(sh);
        address[] memory ts = v.tokens();
        uint256 value;
        for (uint256 i; i < ts.length; ++i) {
            (uint256 px,) = factory.priceAdapter().priceOf(ts[i]);
            value += amts[i] * px / 1e18;
        }
        sellAll(2); // minimum 0 passed
        assertGe(league.potUsdOf(2) * 1e12, value * 9_000 / 10_000, "sold at 90% or better");
    }

    /// Audit 23 Dec, finding 2: prizes the keeper submits wait a day; the owner can send them back,
    /// and nothing pays until then.
    function test_owner_can_challenge_prizes_before_they_pay() public {
        toRound(1);
        uint256 k = stakeAs(kemi, v, 60e18);
        stakeAs(ada, v2, 4e18);
        vm.warp(league.roundEnd(2) + 1);
        vm.prank(keeper);
        league.voidRound(1);
        sellAll(2);
        uint256 pot = league.potUsdOf(2);
        uint256 take = pot * 1000 / 10_000;
        uint256[] memory bad = new uint256[](2);
        bad[league.leagueBaskets(0) == address(v2) ? 0 : 1] = pot - take; // all to the loser
        vm.prank(keeper);
        league.settle(2, bad, keccak256("bad"));
        vm.prank(keeper);
        vm.expectRevert(abi.encodeWithSelector(FundingLeague.WrongRound.selector, uint32(2)));
        league.voidRound(2); // a submitted round only voids after a challenge
        vm.prank(kemi);
        vm.expectRevert();
        league.challenge(2);
        league.challenge(2);
        vm.warp(block.timestamp + 1 days);
        vm.expectRevert(abi.encodeWithSelector(FundingLeague.NotProposed.selector, uint32(2)));
        league.finalizeRound(2);
        uint256[] memory good = new uint256[](2);
        good[league.leagueBaskets(0) == address(v) ? 0 : 1] = pot - take;
        settleAndFinalize(2, good, keccak256("good"));
        vm.prank(kemi);
        assertGt(league.claim(k), 0, "the real winner is paid");
        assertEq(usdg.balanceOf(address(league)) <= 2, true, "every dollar of the pot went out but rounding");
    }

    /// Audit 24 Dec: a creator USDC blocks wedged finalizeRound. Their cut is set aside now; a blocked
    /// staker still gets their shares back.
    function test_blocked_receivers_do_not_wedge_the_round() public {
        toRound(1);
        uint256 k = stakeAs(kemi, v, 60e18);
        stakeAs(ada, v2, 4e18);
        vm.warp(league.roundEnd(2) + 1);
        vm.prank(keeper);
        league.voidRound(1);
        sellAll(2);
        uint256 pot = league.potUsdOf(2);
        uint256 take = pot * 1000 / 10_000;
        uint256[] memory prizes = new uint256[](2);
        prizes[league.leagueBaskets(0) == address(v) ? 0 : 1] = pot - take;
        usdg.setBlocked(creator, true);
        usdg.setBlocked(kemi, true);
        settleAndFinalize(2, prizes, keccak256("inputs"));
        assertEq(league.owedUsd(creator), (pot - take) * 500 / 10_000, "cut set aside");
        uint256 sharesBefore = v.balanceOf(kemi);
        vm.prank(kemi);
        league.unstake(k);
        assertGt(v.balanceOf(kemi), sharesBefore, "shares back though USDC is blocked");
        assertGt(league.owedUsd(kemi), 0, "prize set aside");
        usdg.setBlocked(creator, false);
        uint256 o = league.owedUsd(creator);
        vm.prank(creator);
        assertEq(league.claimOwed(creator), o);
    }
}
