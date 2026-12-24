// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {OutcomeVault} from "../contracts/hip4/OutcomeVault.sol";
import {OutcomeFactory} from "../contracts/hip4/OutcomeFactory.sol";
import {OutcomePriceAdapter} from "../contracts/hip4/OutcomePriceAdapter.sol";
import {IOutcomeReader} from "../contracts/interfaces/IOutcomeReader.sol";
import {IPriceAdapter} from "../contracts/interfaces/IPriceAdapter.sol";
import {MockStock} from "../contracts/mocks/MockStock.sol";
import {MockOutcomeCore} from "../contracts/mocks/MockOutcomeCore.sol";

/// HIP-4 outcome vaults against a HyperCore stand-in that keeps real balances in HyperCore's
/// units and runs the real CoreWriter bytes one L1 block late.
contract OutcomeVaultTest is Test {
    MockStock usdc;
    MockOutcomeCore core;
    OutcomeFactory factory;
    OutcomeVault yes;
    OutcomeVault no;
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");
    address carol = makeAddr("carol");
    address treasury = makeAddr("treasury");
    uint256 constant USD = 1e6;
    uint256 constant UNIT = 1e6; // one share
    uint32 constant OUTCOME = 2965;
    uint32 constant YES = OUTCOME * 10;
    uint32 constant NO = OUTCOME * 10 + 1;
    uint64 settleAt;

    function setUp() public {
        vm.warp(1_800_000_000);
        usdc = new MockStock("USD Coin", "USDC", 6);
        core = new MockOutcomeCore(address(usdc));
        core.setStatus(OUTCOME, 1);
        core.setBook(YES, 0.48e8, 10_000, 0.50e8, 10_000);
        core.setBook(NO, 0.50e8, 10_000, 0.52e8, 10_000);
        factory = new OutcomeFactory(
            address(this), address(usdc), address(core), address(core), IOutcomeReader(address(core)), treasury
        );
        settleAt = uint64(block.timestamp + 3 days);
        yes = OutcomeVault(factory.list(OUTCOME, 0, settleAt, 5_000 * USD, "S&P 500 up Friday: Yes", "SPX-Y"));
        no = OutcomeVault(factory.list(OUTCOME, 1, settleAt, 5_000 * USD, "S&P 500 up Friday: No", "SPX-N"));
        address[3] memory people = [alice, bob, carol];
        for (uint256 i; i < 3; i++) {
            usdc.mint(people[i], 10_000 * USD);
            vm.startPrank(people[i]);
            usdc.approve(address(yes), type(uint256).max);
            usdc.approve(address(no), type(uint256).max);
            vm.stopPrank();
        }
    }

    // ---------------------------------------------------------------- helpers
    /// One L1 block passes and the clock moves past the fill wait.
    function _tick() internal {
        vm.warp(block.timestamp + 21);
        core.advance(10);
    }

    /// Run a vault's batch to the end: poke, let Core act, repeat until idle.
    function _run(OutcomeVault v) internal {
        for (uint256 i; i < 8; i++) {
            v.poke();
            if (v.phase() == OutcomeVault.Phase.IDLE) return;
            _tick();
        }
        revert("batch did not finish");
    }

    function _mint(OutcomeVault v, address who, uint256 usd, uint64 maxPx) internal returns (uint256 id) {
        vm.prank(who);
        id = v.requestMint(usd, maxPx);
    }

    function _redeem(OutcomeVault v, address who, uint256 units, uint64 minPx) internal returns (uint256 id) {
        vm.prank(who);
        id = v.requestRedeem(units, minPx);
    }

    /// Every token is backed by a share on Core (or sits in the vault waiting to be sold).
    function _assertBacked(OutcomeVault v) internal view {
        uint256 coreUnits = core.sharesWei(address(v), v.encoding()) * 10; // the mock's own record
        assertLe(v.totalSupply(), coreUnits, "tokens without shares");
    }

    // ---------------------------------------------------------------- listing
    function test_listChecksHardLimits() public {
        vm.expectRevert(abi.encodeWithSelector(OutcomeFactory.AlreadyListed.selector, YES));
        factory.list(OUTCOME, 0, settleAt, 100 * USD, "x", "x");
        uint64 far = uint64(block.timestamp + 15 days);
        vm.expectRevert(abi.encodeWithSelector(OutcomeFactory.BadSettleTime.selector, far));
        factory.list(7, 0, far, 100 * USD, "x", "x");
        uint64 soon = uint64(block.timestamp + 10 minutes);
        vm.expectRevert(abi.encodeWithSelector(OutcomeFactory.BadSettleTime.selector, soon));
        factory.list(7, 0, soon, 100 * USD, "x", "x");
        vm.expectRevert(abi.encodeWithSelector(OutcomeFactory.NotTrading.selector, uint32(7)));
        factory.list(7, 0, settleAt, 100 * USD, "x", "x");
        core.setStatus(7, 1);
        vm.expectRevert(abi.encodeWithSelector(OutcomeFactory.BadCap.selector, 6_000 * USD));
        factory.list(7, 0, settleAt, 6_000 * USD, "x", "x");
        vm.prank(alice);
        vm.expectRevert();
        factory.list(7, 0, settleAt, 100 * USD, "x", "x");
        address v = factory.list(7, 1, settleAt, 100 * USD, "x", "x");
        assertEq(OutcomeVault(v).assetId(), 100_000_071);
        assertEq(factory.vaultCount(), 3);
    }

    function test_cloneCannotBeReinitialized() public {
        vm.expectRevert(OutcomeVault.AlreadyInitialized.selector);
        yes.initialize(address(0), address(0), address(0), address(0), address(0), 1, 0, 1, 1, "", "");
        OutcomeVault impl = OutcomeVault(factory.implementation());
        vm.expectRevert(OutcomeVault.AlreadyInitialized.selector);
        impl.initialize(address(0), address(0), address(0), address(0), address(0), 1, 0, 1, 1, "", "");
    }

    // ------------------------------------------------------------------ mint
    function test_mintFillsAtAskAndRefundsTheRest() public {
        _mint(yes, alice, 100 * USD, 0.55e8);
        assertEq(usdc.balanceOf(alice), 9_900 * USD);
        _run(yes);
        // Budget 100 / 1.003 = 99.70; limit min(0.50 * 1.01, 0.55) = 0.505 -> 197 shares, filled at 0.50.
        assertEq(yes.balanceOf(alice), 197 * UNIT);
        uint256 spent = 197 * 0.5e6; // 98.50
        uint256 fee = (spent * 30 + 9_999) / 10_000;
        assertEq(usdc.balanceOf(treasury), fee);
        assertEq(usdc.balanceOf(alice), 10_000 * USD - spent - fee);
        // The IOC carried the real encoding: asset 100_000_000 + 29650, price 0.505, 197 shares.
        bytes memory o = core.lastOrder();
        assertEq(uint8(o[0]), 1);
        _assertBacked(yes);
        assertEq(yes.escrowBuyUsd(), 0);
        assertEq(usdc.balanceOf(address(yes)), yes.evmBooked());
    }

    function test_partialFillPaysWhatFilledAndReturnsTheRestAtOnce() public {
        core.setBook(YES, 0.48e8, 10_000, 0.50e8, 40); // only 40 shares on offer
        _mint(yes, alice, 100 * USD, 0.55e8);
        _run(yes);
        assertEq(yes.balanceOf(alice), 40 * UNIT);
        uint256 spent = 20 * USD;
        uint256 fee = (spent * 30 + 9_999) / 10_000;
        assertEq(usdc.balanceOf(alice), 10_000 * USD - spent - fee);
        (,, OutcomeVault.ReqState st,,,) = yes.requests(0);
        assertEq(uint8(st), uint8(OutcomeVault.ReqState.DONE));
        _assertBacked(yes);
    }

    function test_batchSharesOneOrderInProportion() public {
        _mint(yes, alice, 100 * USD, 0.55e8);
        _mint(yes, bob, 50 * USD, 0.60e8);
        _run(yes);
        // One IOC for both: they get shares in proportion to their budgets.
        assertApproxEqAbs(yes.balanceOf(alice), 2 * yes.balanceOf(bob), 2 * UNIT);
        assertEq(yes.balanceOf(alice) + yes.balanceOf(bob), 296 * UNIT);
        _assertBacked(yes);
    }

    function test_priceAboveLimitWaitsThenReturnsAfterThreeBatches() public {
        _mint(yes, alice, 100 * USD, 0.45e8); // below the 0.50 ask
        for (uint256 i; i < 2; i++) {
            yes.poke();
            (,,, uint8 tries,,) = yes.requests(0);
            assertEq(tries, i + 1);
        }
        assertEq(usdc.balanceOf(alice), 9_900 * USD);
        yes.poke();
        assertEq(usdc.balanceOf(alice), 10_000 * USD, "returned after 3 tries");
    }

    function test_noFillWhenTheAskRunsAwayReturnsEverything() public {
        _mint(yes, alice, 100 * USD, 0.55e8);
        yes.poke(); // bridge in
        _tick();
        yes.poke(); // order sent at 0.505
        core.setBook(YES, 0.48e8, 10_000, 0.60e8, 10_000); // someone took the ask first
        _tick();
        _run(yes);
        assertEq(yes.balanceOf(alice), 0);
        assertEq(usdc.balanceOf(alice), 10_000 * USD);
        assertEq(usdc.balanceOf(treasury), 0);
    }

    function test_droppedOrderIsMeasuredAsNoFill() public {
        core.setDropOrders(true);
        _mint(yes, alice, 100 * USD, 0.55e8);
        _run(yes);
        assertEq(yes.totalSupply(), 0);
        assertEq(usdc.balanceOf(alice), 10_000 * USD);
    }

    function test_hardLimitsOnRequests() public {
        vm.startPrank(alice);
        vm.expectRevert(OutcomeVault.BadAmount.selector);
        yes.requestMint(0.5e6, 0.55e8);
        vm.expectRevert(OutcomeVault.BadAmount.selector);
        yes.requestMint(251 * USD, 0.55e8);
        vm.expectRevert(OutcomeVault.BadPrice.selector);
        yes.requestMint(10 * USD, 1e8);
        vm.stopPrank();
        core.setBook(YES, 0.48e8, 10_000, 0, 0);
        vm.prank(alice);
        vm.expectRevert(OutcomeVault.NoBook.selector);
        yes.requestMint(10 * USD, 0.55e8);
    }

    function test_capPerSide() public {
        core.setStatus(OUTCOME + 1, 1);
        OutcomeVault small = OutcomeVault(factory.list(OUTCOME + 1, 0, settleAt, 300 * USD, "s", "s"));
        core.setBook((OUTCOME + 1) * 10, 0.48e8, 10_000, 0.50e8, 10_000);
        vm.startPrank(alice);
        usdc.approve(address(small), type(uint256).max);
        small.requestMint(200 * USD, 0.55e8);
        vm.expectRevert(abi.encodeWithSelector(OutcomeVault.CapReached.selector, 300 * USD));
        small.requestMint(150 * USD, 0.55e8);
        vm.stopPrank();
    }

    function test_buysStopThirtyMinutesBeforeSettlement() public {
        _mint(yes, alice, 100 * USD, 0.55e8);
        vm.warp(settleAt - 29 minutes);
        vm.prank(bob);
        vm.expectRevert(OutcomeVault.BuysClosed.selector);
        yes.requestMint(10 * USD, 0.55e8);
        yes.poke(); // the open buy can no longer run: returned in full
        assertEq(usdc.balanceOf(alice), 10_000 * USD);
    }

    function test_pausedBuysNeverStopSales() public {
        _mint(yes, alice, 100 * USD, 0.55e8);
        _run(yes);
        factory.setBuysPaused(address(yes), true);
        vm.prank(bob);
        vm.expectRevert(OutcomeVault.BuysClosed.selector);
        yes.requestMint(10 * USD, 0.55e8);
        _redeem(yes, alice, 100 * UNIT, 0.40e8);
        _run(yes);
        assertEq(yes.balanceOf(alice), 97 * UNIT);
        vm.prank(alice);
        vm.expectRevert();
        yes.setBuysPaused(false);
    }

    function test_cancelOpenRequest() public {
        uint256 id = _mint(yes, alice, 100 * USD, 0.45e8);
        vm.prank(bob);
        vm.expectRevert(OutcomeVault.NotOwner.selector);
        yes.cancel(id);
        vm.prank(alice);
        yes.cancel(id);
        assertEq(usdc.balanceOf(alice), 10_000 * USD);
        vm.prank(alice);
        vm.expectRevert(OutcomeVault.NotOpen.selector);
        yes.cancel(id);
    }

    function test_cannotCancelOnceInABatch() public {
        uint256 id = _mint(yes, alice, 100 * USD, 0.55e8);
        yes.poke();
        vm.prank(alice);
        vm.expectRevert(OutcomeVault.NotOpen.selector);
        yes.cancel(id);
    }

    function test_pokeWaitsForCore() public {
        _mint(yes, alice, 100 * USD, 0.55e8);
        yes.poke();
        assertFalse(yes.pokeDue());
        vm.expectRevert(OutcomeVault.Busy.selector);
        yes.poke(); // deposit not on Core yet
        core.advance(1);
        assertTrue(yes.pokeDue());
        yes.poke(); // order sent
        core.advance(1);
        vm.expectRevert(OutcomeVault.Busy.selector);
        yes.poke(); // fill wait not over
    }

    // ---------------------------------------------------------------- redeem
    function test_redeemSellsAtBidMinusFees() public {
        _mint(yes, alice, 100 * USD, 0.55e8);
        _run(yes);
        uint256 before = usdc.balanceOf(alice);
        uint256 tBefore = usdc.balanceOf(treasury);
        _redeem(yes, alice, 100 * UNIT, 0.40e8);
        assertEq(yes.balanceOf(alice), 97 * UNIT);
        _run(yes);
        // 100 shares at the 0.48 bid = 48.00, Core keeps 0.07%, we keep 0.30%.
        uint256 got = 48 * USD - 48 * USD * 7 / 10_000;
        uint256 fee = (got * 30 + 9_999) / 10_000;
        assertEq(usdc.balanceOf(alice) - before, got - fee);
        assertEq(usdc.balanceOf(treasury) - tBefore, fee);
        assertEq(yes.totalSupply(), 97 * UNIT);
        _assertBacked(yes);
    }

    function test_redeemFractionKeepsTheFractionBack() public {
        _mint(yes, alice, 100 * USD, 0.55e8);
        _run(yes);
        _redeem(yes, alice, 10.5e6, 0.40e8); // 10.5 shares: Core sells whole shares only
        _run(yes);
        assertEq(yes.balanceOf(alice), 197 * UNIT - 10 * UNIT);
        _assertBacked(yes);
    }

    function test_redeemBelowMinPriceWaits() public {
        _mint(yes, alice, 100 * USD, 0.55e8);
        _run(yes);
        _redeem(yes, alice, 50 * UNIT, 0.49e8); // bid is 0.48
        yes.poke();
        yes.poke();
        assertEq(yes.balanceOf(alice), 147 * UNIT);
        yes.poke();
        assertEq(yes.balanceOf(alice), 197 * UNIT, "tokens back after 3 tries");
    }

    // -------------------------------------------------------- netting at mid
    function test_buysAndSalesCrossAtMidWithNoCoreOrder() public {
        _mint(yes, alice, 100 * USD, 0.55e8);
        _run(yes);
        uint256 coreBefore = core.sharesWei(address(yes), YES);
        _redeem(yes, alice, 100 * UNIT, 0.45e8);
        _mint(yes, bob, 30 * USD, 0.55e8);
        uint256 aliceUsd = usdc.balanceOf(alice);
        uint256 tBefore = usdc.balanceOf(treasury);
        yes.poke();
        // Mid 0.49. Bob's budget 30 / 1.003 = 29.91 -> 61.04 shares from Alice's escrow, on HyperEVM.
        uint256 units = yes.balanceOf(bob);
        assertApproxEqAbs(units, uint256(29_910_269) * 1e8 / 0.49e8, 1);
        assertEq(core.sharesWei(address(yes), YES), coreBefore, "no Core trade for the crossed part");
        uint256 paid = (units * 0.49e8 + 1e8 - 1) / 1e8;
        uint256 feeSell = (paid * 30 + 9_999) / 10_000;
        assertEq(usdc.balanceOf(alice) - aliceUsd, paid - feeSell);
        assertGt(usdc.balanceOf(treasury), tBefore);
        // The rest of Alice's sale went to Core in the same poke.
        assertEq(uint8(yes.phase()), uint8(OutcomeVault.Phase.ORDER));
        _tick();
        _run(yes);
        // Core sells whole shares only: the fraction of Alice's sale left after crossing comes back.
        uint256 rest = 100 * UNIT - units;
        assertEq(yes.balanceOf(alice), 97 * UNIT + rest % UNIT);
        assertEq(yes.totalSupply(), 97 * UNIT + rest % UNIT + units);
        _assertBacked(yes);
        assertLe(yes.evmBooked(), usdc.balanceOf(address(yes)));
    }

    // ------------------------------------------------------------ bridging
    function test_droppedSendIsRetried() public {
        _mint(yes, alice, 100 * USD, 0.55e8);
        yes.poke();
        _tick();
        yes.poke();
        _tick();
        core.setDropSends(true);
        yes.poke(); // measured; refund send dropped by Core
        _tick();
        vm.expectRevert(OutcomeVault.Busy.selector);
        yes.poke();
        vm.warp(block.timestamp + 2 minutes);
        core.setDropSends(false);
        yes.poke(); // sends again
        _tick();
        yes.poke();
        assertEq(uint8(yes.phase()), uint8(OutcomeVault.Phase.IDLE));
        assertEq(yes.balanceOf(alice), 197 * UNIT);
        assertEq(usdc.balanceOf(alice), 10_000 * USD - 98.5e6 - 295_500);
    }

    function test_newAccountActivationFeeIsSharedByTheFirstBatch() public {
        core.setDepositFee8(1e8); // $1 kept to open the Core account
        _mint(yes, alice, 100 * USD, 0.55e8);
        yes.poke();
        _tick();
        vm.expectRevert(OutcomeVault.Busy.selector);
        yes.poke(); // $1 short, inside the grace period
        vm.warp(block.timestamp + 2 minutes);
        _run(yes);
        // 98.70 left to spend at 0.505 -> 195 shares.
        assertEq(yes.balanceOf(alice), 195 * UNIT);
        assertEq(usdc.balanceOf(address(yes)), yes.evmBooked());
        _assertBacked(yes);
    }

    function test_lostBridgeWaits() public {
        core.setHoldDeposits(true);
        _mint(yes, alice, 100 * USD, 0.55e8);
        yes.poke();
        vm.warp(block.timestamp + 1 hours);
        core.advance(10);
        vm.expectRevert(OutcomeVault.Busy.selector);
        yes.poke(); // nothing landed: never orders against money that isn't there
    }

    /// Audit 23 Dec, finding 4: a deposit Core never credits wedged the vault for good, settlement
    /// included. After STUCK_AFTER the batch takes the loss and the vault moves on.
    function test_lostBridgeIsWrittenOffAfterSixHours() public {
        core.setHoldDeposits(true);
        _mint(yes, alice, 100 * USD, 0.55e8);
        yes.poke();
        assertFalse(yes.pokeDue());
        vm.warp(block.timestamp + 6 hours);
        core.advance(10);
        assertTrue(yes.pokeDue());
        uint256 aliceBefore = usdc.balanceOf(alice);
        _run(yes);
        assertEq(yes.balanceOf(alice), 0, "nothing bought with money that never landed");
        // The fee reserve never left HyperEVM: it goes back. The budget is the loss.
        uint256 reserve = 100 * USD - uint256(100 * USD) * 10_000 / 10_030;
        assertEq(usdc.balanceOf(alice) - aliceBefore, reserve);
        assertEq(usdc.balanceOf(address(yes)), yes.evmBooked());
        // The next buy works.
        core.setHoldDeposits(false);
        _mint(yes, bob, 100 * USD, 0.55e8);
        _run(yes);
        assertEq(yes.balanceOf(bob), 197 * UNIT);
    }

    /// A send to HyperEVM debited on Core that never arrives: after STUCK_AFTER the batch
    /// finishes with what arrived instead of reverting Busy forever.
    function test_lostSendOutIsWrittenOffAfterSixHours() public {
        _mint(yes, alice, 100 * USD, 0.55e8);
        yes.poke();
        _tick();
        yes.poke(); // order
        _tick();
        core.setHoldOuts(true);
        yes.poke(); // measured; the unspent $1.20 heads back
        _tick();
        vm.expectRevert(OutcomeVault.Busy.selector);
        yes.poke();
        vm.warp(block.timestamp + 6 hours);
        yes.poke();
        assertEq(uint8(yes.phase()), uint8(OutcomeVault.Phase.IDLE));
        assertEq(yes.balanceOf(alice), 197 * UNIT, "the shares that filled are hers");
        assertEq(usdc.balanceOf(address(yes)), yes.evmBooked());
    }

    /// Audit 23 Dec, finding 6: a refund to a receiver USDC blocks reverted poke for the buy
    /// behind it. The refund is set aside now and claimed once it can move.
    function test_blockedRefundDoesNotStallPoke() public {
        _mint(yes, alice, 100 * USD, 0.40e8); // below the ask: waits, then is returned
        _mint(yes, bob, 100 * USD, 0.55e8);
        usdc.setBlocked(alice, true);
        for (uint256 i; i < 3; i++) {
            _run(yes);
        }
        assertEq(yes.balanceOf(bob), 197 * UNIT, "the fitting buy went through");
        assertEq(yes.owed(alice), 100 * USD);
        assertEq(usdc.balanceOf(address(yes)), yes.evmBooked(), "set-aside money is still booked");
        vm.prank(alice);
        vm.expectRevert();
        yes.claimOwed(alice);
        usdc.setBlocked(alice, false);
        vm.prank(alice);
        assertEq(yes.claimOwed(alice), 100 * USD);
        assertEq(usdc.balanceOf(alice), 10_000 * USD);
        assertEq(usdc.balanceOf(address(yes)), yes.evmBooked());
    }

    // ------------------------------------------------------------ settlement
    function test_settlementPaysEachSide() public {
        _mint(yes, alice, 100 * USD, 0.55e8);
        _mint(no, bob, 100 * USD, 0.60e8);
        _run(yes);
        _run(no);
        assertEq(yes.balanceOf(alice), 197 * UNIT);
        // Bob's limit is min(0.52 * 1.01, 0.60) = 0.5252: 99.70 / 0.5252 -> 189 shares, filled at 0.52.
        assertEq(no.balanceOf(bob), 189 * UNIT);

        vm.prank(alice);
        vm.expectRevert(OutcomeVault.NotSettled.selector);
        yes.redeemSettled(1);
        vm.expectRevert(OutcomeVault.NotSettled.selector);
        yes.finalizeSettlement();

        // Hyperliquid can mark it settled before the shares are paid out: still not settled for us.
        core.setStatus(OUTCOME, 2);
        vm.warp(settleAt);
        vm.expectRevert(OutcomeVault.NotSettled.selector);
        yes.finalizeSettlement();
        core.setStatus(OUTCOME, 1);
        usdc.mint(address(core), 1_000 * USD); // the other side of the trades, paid out at settlement
        address[] memory holders = new address[](2);
        holders[0] = address(yes);
        holders[1] = address(no);
        core.settle(OUTCOME, holders, 1e8); // Yes wins
        yes.finalizeSettlement();
        no.finalizeSettlement();
        assertTrue(no.settled(), "nothing to bring back: settled at once");
        _tick();
        yes.poke();
        assertTrue(yes.settled());
        (uint256 p, bool ok) = yes.priceChecked();
        assertTrue(ok);
        assertEq(p, 1e18);

        uint256 before = usdc.balanceOf(alice);
        vm.prank(alice);
        yes.redeemSettled(197 * UNIT);
        assertEq(usdc.balanceOf(alice) - before, 197 * USD);
        uint256 bobBefore = usdc.balanceOf(bob);
        uint256 bobUnits = no.balanceOf(bob);
        vm.prank(bob);
        no.redeemSettled(bobUnits);
        assertEq(usdc.balanceOf(bob), bobBefore);
        assertEq(no.totalSupply(), 0);
    }

    function test_settlementAtHalfAndOpenRequestsReturned() public {
        _mint(yes, alice, 100 * USD, 0.55e8);
        _run(yes);
        _redeem(yes, alice, 10 * UNIT, 0.49e8); // waits: below the bid
        vm.warp(settleAt);
        usdc.mint(address(core), 1_000 * USD);
        address[] memory holders = new address[](1);
        holders[0] = address(yes);
        core.settle(OUTCOME, holders, 0.5e8);
        yes.finalizeSettlement();
        assertEq(yes.balanceOf(alice), 197 * UNIT, "open sale returned before the payout");
        _tick();
        yes.poke();
        vm.prank(alice);
        yes.redeemSettled(197 * UNIT);
        assertEq(usdc.balanceOf(alice), 10_000 * USD - 98.5e6 - 295_500 + 98.5e6);
        vm.expectRevert(OutcomeVault.AlreadySettled.selector);
        yes.poke();
    }

    function test_salesStopFiveMinutesBeforeSettlement() public {
        _mint(yes, alice, 100 * USD, 0.55e8);
        _run(yes);
        vm.warp(settleAt - 4 minutes);
        vm.prank(alice);
        vm.expectRevert(OutcomeVault.SalesClosed.selector);
        yes.requestRedeem(UNIT, 0);
    }

    // ---------------------------------------------------------- price adapter
    function test_priceAdapterMarksAtBid() public {
        OutcomePriceAdapter a = new OutcomePriceAdapter(address(this), IPriceAdapter(address(0)));
        a.setOutcome(address(yes), true);
        (uint256 p, bool ok) = a.priceOf(address(yes));
        assertTrue(ok);
        assertEq(p, 0.48e18);
        core.setBook(YES, 0, 0, 0.50e8, 10);
        (p, ok) = a.priceOf(address(yes));
        assertFalse(ok, "no bid, no usable price");
        // Audit 23 Dec, finding 7: a bid pushed to 0.89 with no ask beside it doesn't count.
        core.setBook(YES, 0.89e8, 1, 0, 0);
        (, ok) = a.priceOf(address(yes));
        assertFalse(ok, "lone bid");
        core.setBook(YES, 0.89e8, 1, 0.99e8, 1);
        (, ok) = a.priceOf(address(yes));
        assertFalse(ok, "10-cent spread");
        core.setBook(YES, 0.89e8, 1, 0.94e8, 1);
        (p, ok) = a.priceOf(address(yes));
        assertTrue(ok, "5-cent spread");
        assertEq(p, 0.89e18);
        (, ok) = a.priceOf(address(usdc));
        assertFalse(ok);
    }

    // ------------------------------------------------------------------ fuzz
    function testFuzz_mintAndRedeemStayBacked(uint256 a, uint256 b, uint256 depth, uint64 lim) public {
        a = bound(a, 1 * USD, 250 * USD);
        b = bound(b, 1 * USD, 250 * USD);
        depth = bound(depth, 1, 2_000);
        lim = uint64(bound(lim, 0.50e8, 0.99e8));
        core.setBook(YES, 0.48e8, 10_000, 0.50e8, depth);
        _mint(yes, alice, a, lim);
        _mint(yes, bob, b, lim);
        _run(yes);
        _assertBacked(yes);
        uint256 units = yes.balanceOf(alice);
        if (units >= UNIT) {
            _redeem(yes, alice, units, 0);
            _run(yes);
            _assertBacked(yes);
        }
        assertEq(yes.escrowBuyUsd(), 0);
        assertLe(yes.evmBooked(), usdc.balanceOf(address(yes)));
        // Nobody gets more back than they put in, before settlement.
        assertLe(usdc.balanceOf(alice) + usdc.balanceOf(bob), 20_000 * USD);
    }
}
