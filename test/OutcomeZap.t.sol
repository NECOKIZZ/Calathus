// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {BasketFactory} from "../contracts/BasketFactory.sol";
import {BasketVault} from "../contracts/BasketVault.sol";
import {ZapRouter} from "../contracts/ZapRouter.sol";
import {OutcomeZap} from "../contracts/hip4/OutcomeZap.sol";
import {MockOutcomeVaultZap} from "../contracts/mocks/MockOutcomeVaultZap.sol";
import {ZapFixture} from "./ZapRouter.t.sol";

/// Dollar orders on Wild baskets that hold an outcome token, filled a batch later.
contract OutcomeZapTest is ZapFixture {
    OutcomeZap desk;
    MockOutcomeVaultZap yes;

    function setUp() public override {
        super.setUp();
        desk = new OutcomeZap(zap, factory);
        zap.setOutcomeZap(address(desk));
        yes = new MockOutcomeVaultZap("yNVDA150", IERC20(address(usdg)));
        prices.set(address(yes), 0.5e18); // 50 cents a share
        factory.setToken(address(yes), BasketFactory.Kind.OUTCOME, true);
        usdg.mint(address(yes), 1_000_000e6); // pays sales
        vm.prank(kemi);
        usdg.approve(address(desk), type(uint256).max);
    }

    /// NVDA 50%, SPY 45%, yNVDA150 5%, sorted
    function newBasket() internal view returns (BasketFactory.NewBasket memory p, uint256 yesAt) {
        address[3] memory t = [address(st[0]), address(st[1]), address(yes)];
        uint16[3] memory w = [uint16(5000), 4500, 500];
        for (uint256 i; i < 3; ++i) {
            for (uint256 j = i + 1; j < 3; ++j) {
                if (t[j] < t[i]) (t[i], t[j], w[i], w[j]) = (t[j], t[i], w[j], w[i]);
            }
        }
        p.name = "NVDA call";
        p.symbol = "NVCALL";
        p.thesis = "A test thesis: these stocks belong together for reasons this test does not need to argue.";
        p.tokens = new address[](3);
        p.weightsBps = new uint16[](3);
        p.seedAmounts = new uint256[](3);
        for (uint256 i; i < 3; ++i) {
            p.tokens[i] = t[i];
            p.weightsBps[i] = w[i];
            if (t[i] == address(yes)) yesAt = i;
        }
        p.mode = BasketVault.Mode.RIDER;
    }

    function lim(uint256 at, uint64 px) internal pure returns (uint64[] memory l) {
        l = new uint64[](3);
        l[at] = px;
    }

    function createOne() internal returns (BasketVault b, uint256 yesAt) {
        BasketFactory.NewBasket memory p;
        (p, yesAt) = newBasket();
        vm.prank(kemi);
        uint256 id = desk.create(p, 300e6, all1(), lim(yesAt, 0.52e8), 1);
        assertFalse(desk.ready(id));
        vm.expectRevert(OutcomeZap.NotReady.selector);
        desk.fill(id);
        // the batch: $15 bought 29 shares at 51 cents, 21 cents back
        yes.fillMint(desk.legsOf(id)[0].id, 29e6, 14.79e6);
        desk.fill(id);
        OutcomeZap.Order memory o = desk.order(id);
        assertEq(uint8(o.state), uint8(OutcomeZap.State.FILLED));
        b = BasketVault(o.basket);
        assertEq(b.creator(), kemi, "created for the buyer, not the desk");
        assertEq(b.balanceOf(kemi), o.result);
        assertEq(b.held(address(yes)), 29e6, "the outcome tokens are in the basket");
    }

    function test_create_buy_and_sell_with_dollars() public {
        (BasketVault b, uint256 yesAt) = createOne();
        assertEq(usdg.balanceOf(address(desk)), 0, "nothing strands in the desk");

        // buy $100 more: the split follows the basket's holdings
        address[] memory toks = b.tokens();
        uint256[] memory h = b.holdings();
        uint256[] memory sp = new uint256[](3);
        for (uint256 i; i < 3; ++i) sp[i] = h[i] * prices.price(toks[i]) / (i == yesAt ? 1e6 : 1e18);
        uint256 sharesBefore = b.balanceOf(kemi);
        uint256 usdBefore = usdg.balanceOf(kemi);
        vm.prank(kemi);
        uint256 id = desk.buy(address(b), 100e6, sp, all1(), lim(yesAt, 0.52e8), 1);
        OutcomeZap.Leg[] memory ls = desk.legsOf(id);
        assertEq(ls.length, 1);
        (,,,,, uint128 sent) = yes.requests(ls[0].id);
        yes.fillMint(ls[0].id, uint256(sent) * 1e8 / 0.51e8, uint256(sent) * 99 / 100);
        desk.fill(id);
        assertGt(b.balanceOf(kemi), sharesBefore, "shares bought");
        assertApproxEqRel(usdBefore - usdg.balanceOf(kemi), 100e6, 0.02e18, "about $100 spent, change returned");
        assertEq(usdg.balanceOf(address(desk)), 0);

        // sell it all: the stocks now, the outcome tokens a batch later
        uint256 all = b.balanceOf(kemi);
        vm.startPrank(kemi);
        b.approve(address(desk), all);
        uint256 sid = desk.sell(address(b), all, all1(), lim(yesAt, 0.48e8), 0);
        vm.stopPrank();
        OutcomeZap.Leg[] memory sl = desk.legsOf(sid);
        (,,,,, uint128 units) = yes.requests(sl[0].id);
        uint256 before = usdg.balanceOf(kemi);
        yes.fillRedeem(sl[0].id, units, uint256(units) * 49 / 100);
        desk.fill(sid);
        OutcomeZap.Order memory o = desk.order(sid);
        assertEq(uint8(o.state), uint8(OutcomeZap.State.FILLED));
        assertEq(usdg.balanceOf(kemi) - before, o.result, "stocks' dollars and the outcome sale, together");
        assertGt(o.result, 0);
        assertEq(b.balanceOf(kemi), 0);
    }

    function test_unfilled_outcome_leg_refunds_everything() public {
        (BasketVault b, uint256 yesAt) = createOne();
        uint256[] memory sp = new uint256[](3);
        for (uint256 i; i < 3; ++i) sp[i] = i == yesAt ? 5 : 50;
        uint256 before = usdg.balanceOf(kemi);
        vm.prank(kemi);
        uint256 id = desk.buy(address(b), 100e6, sp, all1(), lim(yesAt, 0.4e8), 1);
        // the price never came down to 40 cents: the batch hands the dollars back
        yes.fillMint(desk.legsOf(id)[0].id, 0, 0);
        desk.fill(id);
        assertEq(uint8(desk.order(id).state), uint8(OutcomeZap.State.REFUNDED));
        assertEq(usdg.balanceOf(kemi), before, "every dollar back");
    }

    function test_a_min_the_router_refuses_refunds_in_kind() public {
        (BasketVault b, uint256 yesAt) = createOne();
        uint256[] memory sp = new uint256[](3);
        for (uint256 i; i < 3; ++i) sp[i] = i == yesAt ? 5 : 50;
        uint256 before = usdg.balanceOf(kemi);
        vm.prank(kemi);
        uint256 id = desk.buy(address(b), 100e6, sp, all1(), lim(yesAt, 0.52e8), type(uint256).max);
        yes.fillMint(desk.legsOf(id)[0].id, 9e6, 4.6e6);
        desk.fill(id);
        assertEq(uint8(desk.order(id).state), uint8(OutcomeZap.State.REFUNDED));
        assertEq(yes.balanceOf(kemi) - 1_000_000e6 * 0, 9e6, "the outcome tokens come back in kind");
        assertApproxEqAbs(before - usdg.balanceOf(kemi), 4.6e6, 1, "only what the batch spent is gone");
    }

    function test_cancel_while_waiting_and_not_in_a_batch() public {
        (BasketVault b, uint256 yesAt) = createOne();
        uint256[] memory sp = new uint256[](3);
        for (uint256 i; i < 3; ++i) sp[i] = i == yesAt ? 5 : 50;
        uint256 before = usdg.balanceOf(kemi);
        vm.prank(kemi);
        uint256 id = desk.buy(address(b), 100e6, sp, all1(), lim(yesAt, 0.52e8), 1);
        vm.expectRevert(OutcomeZap.NotOwner.selector);
        desk.cancel(id);
        yes.setInBatch(desk.legsOf(id)[0].id);
        vm.prank(kemi);
        vm.expectRevert(bytes("NotOpen"));
        desk.cancel(id);
        // a fresh order that no batch has picked up comes back whole
        vm.prank(kemi);
        uint256 id2 = desk.buy(address(b), 50e6, sp, all1(), lim(yesAt, 0.52e8), 1);
        vm.prank(kemi);
        desk.cancel(id2);
        assertEq(uint8(desk.order(id2).state), uint8(OutcomeZap.State.REFUNDED));
        assertEq(before - usdg.balanceOf(kemi), 100e6, "only the first order's dollars are still out");
    }

    function test_only_the_desk_creates_for_someone_else() public {
        (BasketFactory.NewBasket memory p,) = newBasket();
        vm.prank(kemi);
        vm.expectRevert(ZapRouter.NotOutcomeZap.selector);
        zap.zapCreateWith(p, 300e6, all1(), 0, new uint256[](3), creator);
    }

    function test_a_plain_zap_cannot_buy_an_outcome_leg() public {
        (BasketVault b, uint256 yesAt) = createOne();
        uint256[] memory sp = new uint256[](3);
        for (uint256 i; i < 3; ++i) sp[i] = i == yesAt ? 5 : 50;
        vm.prank(kemi);
        vm.expectRevert(abi.encodeWithSelector(ZapRouter.NoPool.selector, address(yes)));
        zap.zapIn(address(b), 100e6, sp, all1(), 1, kemi);
    }

    function test_zap_out_pays_outcome_tokens_in_kind() public {
        (BasketVault b,) = createOne();
        uint256 all = b.balanceOf(kemi) / 2;
        vm.startPrank(kemi);
        b.approve(address(zap), all);
        zap.zapOut(address(b), all, all1(), 0, kemi);
        vm.stopPrank();
        assertGt(yes.balanceOf(kemi), 0, "the holder gets the outcome tokens to sell on their page");
    }
}
