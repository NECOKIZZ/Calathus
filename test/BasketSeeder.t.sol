// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ZapFixture} from "./ZapRouter.t.sol";
import {BasketFactory} from "../contracts/BasketFactory.sol";
import {BasketVault} from "../contracts/BasketVault.sol";
import {BasketSeeder, IRouterForSeeder} from "../contracts/BasketSeeder.sol";
import {ZapRouter} from "../contracts/ZapRouter.sol";
import {InverseToken} from "../contracts/InverseToken.sol";
import {MockHyperCore} from "../contracts/mocks/MockHyperCore.sol";
import {MockStock} from "../contracts/mocks/MockStock.sol";

/// Shared basket seeding: several people commit dollars, one price for all, the creator's
/// opening 10% is locked, refunds after 7 days, and only i tokens that are already live.
contract BasketSeederTest is ZapFixture {
    BasketSeeder seeder;
    address bob = makeAddr("bob");
    address ada = makeAddr("ada");

    function setUp() public override {
        super.setUp();
        seeder = new BasketSeeder(usdg, factory, IRouterForSeeder(address(zap)));
        zap.setSeeder(address(seeder));
        address[3] memory people = [creator, bob, ada];
        for (uint256 i; i < 3; ++i) {
            usdg.mint(people[i], 100_000e6);
            vm.prank(people[i]);
            usdg.approve(address(seeder), type(uint256).max);
        }
        vm.prank(kemi);
        usdg.approve(address(seeder), type(uint256).max);
    }

    /// Sort tokens ascending (the factory's rule) and carry the weights along.
    function basket(address[] memory ts, uint16[] memory ws) internal pure returns (BasketFactory.NewBasket memory p) {
        uint256 n = ts.length;
        for (uint256 i; i < n; ++i) {
            for (uint256 j = i + 1; j < n; ++j) {
                if (ts[j] < ts[i]) (ts[i], ts[j], ws[i], ws[j]) = (ts[j], ts[i], ws[j], ws[i]);
            }
        }
        p.name = "Shared Three";
        p.symbol = "SH3";
        p.thesis = "A test thesis: these stocks belong together for reasons this test does not need to argue.";
        p.tokens = ts;
        p.weightsBps = ws;
        p.seedAmounts = new uint256[](n);
        p.creatorFeeBps = 25;
        p.mode = BasketVault.Mode.RIDER;
    }

    /// The fixture's three stocks at 50/25/25: a variation of CORE3 (16 points apart), so the seed
    /// target is max(1 HYPE = $40, $12 / 25% = $48, second variant $20) = $48.
    function threeStocks() internal view returns (BasketFactory.NewBasket memory) {
        address[] memory ts = new address[](3);
        uint16[] memory ws = new uint16[](3);
        address[] memory core = v.tokens();
        (ts[0], ts[1], ts[2]) = (core[0], core[1], core[2]);
        (ws[0], ws[1], ws[2]) = (5000, 2500, 2500);
        return basket(ts, ws);
    }

    function ones(uint256 n) internal pure returns (uint16[] memory f) {
        f = new uint16[](n);
        for (uint256 i; i < n; ++i) f[i] = 10_000;
    }

    function round(uint256 id) internal view returns (BasketSeeder.Round memory r) {
        (r.creator, r.status, r.deadline, r.targetUsd, r.requiredUsd18, r.totalUsd, r.creatorLockedUsd, r.basket) =
            seeder.rounds(id);
    }

    // ------------------------------------------------------------------ open
    function test_open_fixes_target_and_needs_ten_percent_from_creator() public {
        BasketFactory.NewBasket memory p = threeStocks();
        vm.prank(creator);
        vm.expectRevert(abi.encodeWithSelector(BasketSeeder.TooSmall.selector, 4.79e6, 4.8e6));
        seeder.open(p, 4.79e6);
        vm.prank(creator);
        uint256 id = seeder.open(p, 4.8e6);
        BasketSeeder.Round memory r = round(id);
        assertEq(r.targetUsd, 48e6, "max(1 HYPE, $12 / 25%, variant $20)");
        assertEq(r.creator, creator);
        assertEq(r.creatorLockedUsd, 4.8e6);
        assertEq(r.totalUsd, 4.8e6);
    }

    function test_open_refuses_a_basket_that_could_never_be_created() public {
        BasketFactory.NewBasket memory p = threeStocks();
        uint16[] memory core = v.weights();
        p.weightsBps = core; // same weights as CORE3: a clone
        vm.prank(creator);
        vm.expectRevert();
        seeder.open(p, 10e6);
    }

    // ------------------------------------------------------------------ fill
    function test_shared_seed_fills_at_one_price_for_everyone() public {
        BasketFactory.NewBasket memory p = threeStocks();
        vm.prank(creator);
        uint256 id = seeder.open(p, 12e6);
        vm.prank(bob);
        seeder.commit(id, 24e6);
        vm.expectRevert(abi.encodeWithSelector(BasketSeeder.NotFull.selector, 36e6, 48e6));
        seeder.fill(id, ones(3));
        vm.prank(ada);
        seeder.commit(id, 12e6);
        uint256 creatorUsdBefore = usdg.balanceOf(creator);
        uint256 treasuryBefore = usdg.balanceOf(treasury);
        vm.prank(kemi); // anyone can fill
        address b = seeder.fill(id, ones(3));

        BasketVault vault = BasketVault(b);
        assertEq(vault.creator(), creator, "whoever opened the seed is the creator");
        assertEq(vault.creatorFeeBps(), 25);
        uint256 sc = vault.balanceOf(creator);
        uint256 sb = vault.balanceOf(bob);
        uint256 sa = vault.balanceOf(ada);
        assertApproxEqAbs(sb, 2 * sa, 2, "twice the money, twice the shares");
        assertApproxEqAbs(sc, sa, 2);
        assertEq(vault.balanceOf(address(seeder)), 0, "the seeder keeps nothing");
        // 1% seed fee on $48: half to the creator, half to the treasury.
        assertEq(usdg.balanceOf(creator) - creatorUsdBefore, 0.24e6);
        assertEq(usdg.balanceOf(treasury) - treasuryBefore, 0.24e6);
        // About $47.5 went into stocks after the fee and the pools' 0.3%: about 4.74 shares at $10.
        assertGt(sc + sb + sa, 4.7e18);
        assertEq(usdg.balanceOf(address(seeder)), 0);
        assertEq(uint8(round(id).status), uint8(BasketSeeder.Status.Filled));
    }

    function test_fill_refuses_a_seed_bought_at_a_bad_price() public {
        BasketFactory.NewBasket memory p = threeStocks();
        vm.prank(creator);
        uint256 id = seeder.open(p, 48e6);
        // The factory's prices now say the stocks are worth 5% less than the pools charge.
        address[] memory ts = v.tokens();
        for (uint256 i; i < 3; ++i) prices.set(ts[i], prices.price(ts[i]) * 95 / 100);
        vm.expectRevert();
        seeder.fill(id, ones(3));
    }

    // ----------------------------------------------------------- withdrawals
    function test_creator_opening_ten_percent_is_locked() public {
        BasketFactory.NewBasket memory p = threeStocks();
        vm.prank(creator);
        uint256 id = seeder.open(p, 5e6);
        assertEq(round(id).creatorLockedUsd, 4.8e6, "only the required 10% locks, not the whole opening");
        vm.prank(creator);
        seeder.commit(id, 7e6);
        vm.prank(creator);
        seeder.withdraw(id, 7.2e6); // everything above the locked 10% can leave
        vm.prank(creator);
        vm.expectRevert(abi.encodeWithSelector(BasketSeeder.Locked.selector, 4.8e6));
        seeder.withdraw(id, 1e6);
    }

    function test_creator_opening_at_fifty_percent_locks_only_ten() public {
        BasketFactory.NewBasket memory p = threeStocks(); // target $48
        vm.prank(creator);
        uint256 id = seeder.open(p, 24e6); // 50% of target
        assertEq(round(id).creatorLockedUsd, 4.8e6);
        uint256 before = usdg.balanceOf(creator);
        vm.prank(creator);
        seeder.withdraw(id, 19.2e6);
        assertEq(usdg.balanceOf(creator) - before, 19.2e6);
        assertEq(round(id).totalUsd, 4.8e6);
    }

    function test_fill_at_deadline_ok_after_deadline_reverts_refunds_only() public {
        BasketFactory.NewBasket memory p = threeStocks();
        vm.prank(creator);
        uint256 id = seeder.open(p, 48e6);
        vm.warp(block.timestamp + 7 days); // exactly at the deadline
        address b = seeder.fill(id, ones(3));
        assertTrue(b != address(0));
    }

    function test_fill_after_deadline_reverts_refunds_only() public {
        BasketFactory.NewBasket memory p = threeStocks();
        vm.prank(creator);
        uint256 id = seeder.open(p, 48e6);
        vm.warp(block.timestamp + 7 days + 1);
        vm.expectRevert(BasketSeeder.Closed.selector);
        seeder.fill(id, ones(3)); // full, but late: deadline means deadline
        uint256 before = usdg.balanceOf(creator);
        vm.prank(creator);
        seeder.refund(id);
        assertEq(usdg.balanceOf(creator) - before, 48e6);
    }

    function test_partial_fill_remainder_returns_to_creator_not_stranded() public {
        BasketFactory.NewBasket memory p = threeStocks();
        // Every pool fills only 99% of its leg, leaving dollars unspent in the router.
        for (uint256 i; i < 3; ++i) pools[i].setFillBps(9900);
        vm.prank(creator);
        uint256 id = seeder.open(p, 48e6);
        uint256 creatorBefore = usdg.balanceOf(creator);
        seeder.fill(id, ones(3));
        assertEq(usdg.balanceOf(address(zap)), 0, "nothing strands in the router");
        assertEq(usdg.balanceOf(address(seeder)), 0, "nothing strands in the seeder");
        // The creator put in everything, so gets half the 1% seed fee ($0.24) plus all the unspent remainder.
        assertGt(usdg.balanceOf(creator) - creatorBefore, 0.24e6);
    }

    /// A fill must never touch another round's money: every open round's commitments sit in the
    /// seeder's one balance.
    function test_fill_leaves_other_rounds_money_alone() public {
        BasketFactory.NewBasket memory p = threeStocks();
        vm.prank(bob);
        uint256 other = seeder.open(p, 40e6); // bob's round, still collecting
        vm.prank(ada);
        seeder.commit(other, 5e6);
        vm.prank(creator);
        uint256 mine = seeder.open(p, 48e6); // a second round, full at once
        uint256 before = usdg.balanceOf(creator);
        seeder.fill(mine, ones(3));
        assertLt(usdg.balanceOf(creator) - before, 1e6, "the filler's creator got only fee half and dust");
        assertEq(usdg.balanceOf(address(seeder)), 45e6, "bob's and ada's $45 must still be in the seeder");
        vm.warp(block.timestamp + 7 days + 1);
        vm.prank(bob);
        assertEq(seeder.refund(other), 40e6);
        vm.prank(ada);
        assertEq(seeder.refund(other), 5e6);
    }

    /// Unspent dollars from a partial fill go back pro rata, like the shares, not all to the creator.
    function test_partial_fill_remainder_goes_back_pro_rata() public {
        BasketFactory.NewBasket memory p = threeStocks();
        for (uint256 i; i < 3; ++i) pools[i].setFillBps(9900);
        vm.prank(creator);
        uint256 id = seeder.open(p, 8e6);
        vm.prank(ada);
        seeder.commit(id, 40e6);
        uint256 adaBefore = usdg.balanceOf(ada);
        seeder.fill(id, ones(3));
        uint256 back = usdg.balanceOf(ada) - adaBefore;
        // $47.52 went to the router, 1% of it unspent: about $0.475, ada's 40/48 is about $0.396
        assertApproxEqAbs(back, 0.396e6, 0.002e6, "ada gets her share of the unspent dollars");
        assertEq(usdg.balanceOf(address(seeder)), 0);
    }

    function test_others_can_leave_before_fill_and_free_their_place() public {
        BasketFactory.NewBasket memory p = threeStocks();
        vm.prank(creator);
        uint256 id = seeder.open(p, 5e6);
        vm.prank(bob);
        seeder.commit(id, 10e6);
        assertEq(seeder.committers(id).length, 2);
        uint256 before = usdg.balanceOf(bob);
        vm.prank(bob);
        seeder.withdraw(id, 10e6);
        assertEq(usdg.balanceOf(bob) - before, 10e6);
        assertEq(seeder.committers(id).length, 1, "place freed");
        assertEq(round(id).totalUsd, 5e6);
    }

    function test_committer_cap_and_freed_places() public {
        BasketFactory.NewBasket memory p = threeStocks();
        vm.prank(creator);
        uint256 id = seeder.open(p, 5e6);
        for (uint256 i = 1; i < 256; ++i) {
            address who = address(uint160(0x5000 + i));
            usdg.mint(who, 1e6);
            vm.startPrank(who);
            usdg.approve(address(seeder), 1e6);
            seeder.commit(id, 1e6);
            vm.stopPrank();
        }
        vm.prank(bob);
        vm.expectRevert(BasketSeeder.TooManyCommitters.selector);
        seeder.commit(id, 1e6);
        address leaver = address(uint160(0x5001));
        vm.prank(leaver);
        seeder.withdraw(id, 1e6);
        vm.prank(bob);
        seeder.commit(id, 1e6);
    }

    // ---------------------------------------------------------------- refund
    function test_refund_after_seven_days_pays_everyone_back() public {
        BasketFactory.NewBasket memory p = threeStocks();
        vm.prank(creator);
        uint256 id = seeder.open(p, 5e6);
        vm.prank(bob);
        seeder.commit(id, 20e6);
        vm.prank(bob);
        vm.expectRevert(BasketSeeder.NotExpired.selector);
        seeder.refund(id);
        vm.warp(block.timestamp + 7 days + 1);
        vm.prank(ada);
        vm.expectRevert(BasketSeeder.Closed.selector);
        seeder.commit(id, 30e6);
        uint256 cb = usdg.balanceOf(creator);
        uint256 bb = usdg.balanceOf(bob);
        vm.prank(creator);
        seeder.refund(id);
        vm.prank(bob);
        seeder.refund(id);
        assertEq(usdg.balanceOf(creator) - cb, 5e6, "the creator's locked 10% comes back too");
        assertEq(usdg.balanceOf(bob) - bb, 20e6);
        vm.expectRevert(BasketSeeder.NotOpen.selector);
        seeder.fill(id, ones(3));
    }

    // ------------------------------------------------------- contract size
    /// Every deployed contract must stay under the 24,576-byte limit (EIP-170), which HyperEVM enforces.
    /// The test chain doesn't, so this is the check that stops a contract quietly growing past it.
    function test_every_contract_fits_the_size_limit() public {
        MockHyperCore core = new MockHyperCore(address(usdg), 1);
        InverseToken inv = new InverseToken(
            "Inverse NVIDIA", "iNVDA", address(usdg), treasury, address(core), address(core), address(core), 7, 1, address(this)
        );
        address[5] memory cs = [address(factory), address(zap), address(seeder), address(v), address(inv)];
        string[5] memory names = ["BasketFactory", "ZapRouter", "BasketSeeder", "BasketVault", "InverseToken"];
        for (uint256 i; i < 4; ++i) assertLe(cs[i].code.length, 24_576, names[i]);
        // InverseToken is built for size (runs: 1, hardhat.config.ts); a test file compiles its own
        // copy with the default settings, so check the deployable build's artifact instead.
        inv;
        assertLe(vm.getDeployedCode("contracts/InverseToken.sol:InverseToken").length, 24_576, names[4]);
    }

    // ------------------------------------------------------- i token legs
    /// Baskets hold only i tokens that are already live (owner's decision, 19 Dec 2026). An unseeded one
    /// is refused at open; once it has seeded on its own, the basket seeds and buys it at NAV.
    function test_only_live_i_tokens_go_into_a_basket() public {
        MockHyperCore core = new MockHyperCore(address(usdg), 1);
        InverseToken inv = new InverseToken(
            "Inverse NVIDIA", "iNVDA", address(usdg), treasury, address(core), address(core), address(core), 7, 1, address(this)
        );
        core.setAccount(address(inv));
        factory.setToken(address(inv), BasketFactory.Kind.INVERSE, true);
        prices.set(address(inv), 1e18);

        address[] memory ts = new address[](4);
        uint16[] memory ws = new uint16[](4);
        address[] memory stocks = v.tokens();
        (ts[0], ts[1], ts[2], ts[3]) = (stocks[0], stocks[1], stocks[2], address(inv));
        (ws[0], ws[1], ws[2], ws[3]) = (3000, 2500, 2500, 2000);
        BasketFactory.NewBasket memory p = basket(ts, ws);

        vm.prank(creator);
        vm.expectRevert(abi.encodeWithSelector(BasketFactory.InverseNotLive.selector, address(inv)));
        seeder.open(p, 100e6);

        // The i token seeds directly, at $200.
        vm.startPrank(bob);
        usdg.approve(address(inv), type(uint256).max);
        inv.commitSeed(200e6);
        vm.stopPrank();
        inv.executeSeed();
        assertTrue(factory.inverseLive(address(inv)));

        // Now the basket can seed: target max(1 HYPE $40, $12 / 20% = $60) = $60.
        vm.prank(creator);
        uint256 id = seeder.open(p, 10e6);
        assertEq(round(id).targetUsd, 60e6);
        vm.prank(ada);
        seeder.commit(id, 50e6);
        address b = seeder.fill(id, ones(4));
        assertApproxEqAbs(inv.balanceOf(b), 11.88e18, 0.01e18, "20% of $59.40 minted at NAV, 0.05% kept");
        assertGt(BasketVault(b).balanceOf(ada), 4 * BasketVault(b).balanceOf(creator));
    }
}
