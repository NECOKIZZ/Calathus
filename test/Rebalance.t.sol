// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {BasketFactory} from "../contracts/BasketFactory.sol";
import {BasketVault} from "../contracts/BasketVault.sol";
import {MockStock} from "../contracts/mocks/MockStock.sol";
import {MockPriceAdapter} from "../contracts/mocks/MockPriceAdapter.sol";
import {BasketRebalancer} from "../contracts/BasketRebalancer.sol";

/// Balanced baskets: the rebalancer trades them back toward their weights, in kind, at the adapter's
/// prices, and can only ever move them toward target.
contract RebalanceTest is Test {
    BasketFactory factory;
    BasketRebalancer rebalancer;
    MockPriceAdapter prices;
    MockStock nvda;
    MockStock msft;
    MockStock amd;
    address kemi = makeAddr("kemi");
    address keeper = makeAddr("keeper");
    address mallory = makeAddr("mallory");

    function setUp() public {
        prices = new MockPriceAdapter();
        factory = new BasketFactory(address(this), prices);
        factory.setHypePriceUsd18(40e18);
        rebalancer = new BasketRebalancer(address(this), factory, 50); // 0.5%
        nvda = stock("NVIDIA", "NVDA", 18, 200e18);
        msft = stock("Microsoft", "MSFT", 8, 500e18);
        amd = stock("AMD", "AMD", 18, 150e18);
        rebalancer.setKeeper(keeper, true);
        factory.setRebalancer(address(rebalancer));
    }

    function stock(string memory n, string memory s, uint8 d, uint256 px) internal returns (MockStock t) {
        t = new MockStock(n, s, d);
        prices.set(address(t), px);
        factory.setToken(address(t), BasketFactory.Kind.STOCK, true);
        t.mint(kemi, 1_000_000 * 10 ** d);
        t.mint(keeper, 1_000_000 * 10 ** d);
        t.mint(mallory, 1_000_000 * 10 ** d);
        vm.prank(kemi);
        t.approve(address(factory), type(uint256).max);
        vm.prank(keeper);
        t.approve(address(rebalancer), type(uint256).max);
        vm.prank(mallory);
        t.approve(address(rebalancer), type(uint256).max);
    }

    /// NVDA 40%, MSFT 30%, AMD 30%, $1,000 seed.
    function create(BasketVault.Mode mode) internal returns (BasketVault v) {
        MockStock[3] memory ts = [nvda, msft, amd];
        uint16[3] memory ws = [uint16(4000), 3000, 3000];
        for (uint256 i; i < 3; ++i) {
            for (uint256 j = i + 1; j < 3; ++j) {
                if (address(ts[j]) < address(ts[i])) {
                    (ts[i], ts[j]) = (ts[j], ts[i]);
                    (ws[i], ws[j]) = (ws[j], ws[i]);
                }
            }
        }
        BasketFactory.NewBasket memory p;
        p.name = "AI Kings";
        p.symbol = "AIK";
        p.thesis = "A test thesis: these stocks belong together for reasons this test does not need to argue.";
        p.mode = mode;
        p.tokens = new address[](3);
        p.weightsBps = new uint16[](3);
        p.seedAmounts = new uint256[](3);
        for (uint256 i; i < 3; ++i) {
            p.tokens[i] = address(ts[i]);
            p.weightsBps[i] = ws[i];
            p.seedAmounts[i] = uint256(1000e18) * ws[i] / 10_000 * 10 ** ts[i].decimals() / prices.price(address(ts[i]));
        }
        vm.prank(kemi);
        v = BasketVault(factory.createBasket(p));
        for (uint256 i; i < 3; ++i) {
            vm.prank(mallory);
            ts[i].approve(address(v), type(uint256).max);
        }
    }

    function idx(BasketVault v, MockStock t) internal view returns (uint256 i) {
        address[] memory ts = v.tokens();
        while (ts[i] != address(t)) ++i;
    }

    /// NVDA doubles: NVDA $800 (57%), MSFT $300, AMD $300 of $1,400.
    function drift() internal {
        prices.set(address(nvda), 400e18);
    }

    // ------------------------------------------------------------------ tests
    function test_tradesTowardTarget() public {
        BasketVault v = create(BasketVault.Mode.REBALANCER);
        drift();
        uint256 nvdaBefore = v.held(address(nvda));
        uint256 msftBefore = v.held(address(msft));
        // sell $100 of NVDA (0.25), buy $100 of MSFT (0.2)
        uint256 s = idx(v, nvda);
        uint256 b = idx(v, msft);
        vm.prank(keeper);
        rebalancer.rebalance(address(v), s, b, 0.25e18, 0.2e8);
        assertEq(v.held(address(nvda)), nvdaBefore - 0.25e18);
        assertEq(v.held(address(msft)), msftBefore + 0.2e8);
        assertEq(nvda.balanceOf(address(v)), v.held(address(nvda)));
        assertEq(msft.balanceOf(address(v)), v.held(address(msft)));
    }

    function test_discountAllowed_butNoMore() public {
        BasketVault v = create(BasketVault.Mode.REBALANCER);
        drift();
        uint256 s = idx(v, nvda);
        uint256 b = idx(v, msft);
        // $100 out, $99.40 in: below the 0.5% discount
        vm.prank(keeper);
        vm.expectRevert();
        rebalancer.rebalance(address(v), s, b, 0.25e18, 0.1988e8);
        // $100 out, $99.50 in: exactly the discount
        vm.prank(keeper);
        rebalancer.rebalance(address(v), s, b, 0.25e18, 0.199e8);
    }

    function test_wildNeverTrades() public {
        BasketVault v = create(BasketVault.Mode.RIDER);
        drift();
        uint256 s = idx(v, nvda);
        uint256 b = idx(v, msft);
        vm.prank(keeper);
        vm.expectRevert(BasketRebalancer.NotBalanced.selector);
        rebalancer.rebalance(address(v), s, b, 0.25e18, 0.2e8);
    }

    function test_onlyKeepers_onlyThroughTheRebalancer_onlyWhileOn() public {
        BasketVault v = create(BasketVault.Mode.REBALANCER);
        drift();
        uint256 s = idx(v, nvda);
        uint256 b = idx(v, msft);
        // not a keeper
        vm.prank(mallory);
        vm.expectRevert(BasketRebalancer.NotKeeper.selector);
        rebalancer.rebalance(address(v), s, b, 0.25e18, 0.2e8);
        // straight to the vault, skipping the checks
        vm.prank(mallory);
        vm.expectRevert(BasketVault.NotRebalancer.selector);
        v.rebalance(s, b, 10e18, 1);
        vm.prank(keeper);
        vm.expectRevert(BasketVault.NotRebalancer.selector);
        v.rebalance(s, b, 10e18, 1);
        // switched off at the factory
        factory.setRebalancer(address(0));
        vm.prank(keeper);
        vm.expectRevert(BasketVault.NotRebalancer.selector);
        rebalancer.rebalance(address(v), s, b, 0.25e18, 0.2e8);
    }

    function test_inBandDoesNothing() public {
        BasketVault v = create(BasketVault.Mode.REBALANCER);
        // NVDA +5%: 41.2%, inside the 2-point band
        prices.set(address(nvda), 210e18);
        uint256 s = idx(v, nvda);
        uint256 b = idx(v, msft);
        vm.prank(keeper);
        vm.expectRevert(BasketRebalancer.NotOutOfBand.selector);
        rebalancer.rebalance(address(v), s, b, 0.01e18, 0.0042e8);
    }

    function test_cannotSellAnUnderweightHolding() public {
        BasketVault v = create(BasketVault.Mode.REBALANCER);
        drift();
        // MSFT is underweight: selling it would move the basket away from target
        uint256 s = idx(v, msft);
        uint256 b = idx(v, nvda);
        vm.prank(keeper);
        vm.expectRevert(BasketRebalancer.NotOutOfBand.selector);
        rebalancer.rebalance(address(v), s, b, 0.1e8, 0.125e18);
    }

    function test_cannotOvershoot() public {
        BasketVault v = create(BasketVault.Mode.REBALANCER);
        drift();
        uint256 s = idx(v, nvda);
        uint256 b = idx(v, msft);
        // $150 into MSFT takes it to 32%, past its 30% target
        vm.prank(keeper);
        vm.expectRevert(BasketRebalancer.Overshoot.selector);
        rebalancer.rebalance(address(v), s, b, 0.375e18, 0.3e8);
        // selling $500 of NVDA takes it to 21%, under its 40% target
        uint256 a = idx(v, amd);
        vm.prank(keeper);
        vm.expectRevert(BasketRebalancer.Overshoot.selector);
        rebalancer.rebalance(address(v), s, a, 1.25e18, 3.3333e18);
    }

    function test_needsEveryPrice() public {
        BasketVault v = create(BasketVault.Mode.REBALANCER);
        drift();
        prices.setBad(address(amd), true);
        uint256 s = idx(v, nvda);
        uint256 b = idx(v, msft);
        vm.prank(keeper);
        vm.expectRevert(abi.encodeWithSelector(BasketRebalancer.NoPrice.selector, address(amd)));
        rebalancer.rebalance(address(v), s, b, 0.25e18, 0.2e8);
    }

    function test_cannotBuyADelistedToken() public {
        BasketVault v = create(BasketVault.Mode.REBALANCER);
        drift();
        factory.setToken(address(msft), BasketFactory.Kind.STOCK, false);
        uint256 s = idx(v, nvda);
        uint256 b = idx(v, msft);
        vm.prank(keeper);
        vm.expectRevert(abi.encodeWithSelector(BasketRebalancer.NotMintable.selector, address(msft)));
        rebalancer.rebalance(address(v), s, b, 0.25e18, 0.2e8);
    }

    function test_badLegs() public {
        BasketVault v = create(BasketVault.Mode.REBALANCER);
        drift();
        uint256 s = idx(v, nvda);
        uint256 b = idx(v, msft);
        vm.startPrank(keeper);
        vm.expectRevert(BasketRebalancer.BadLegs.selector);
        rebalancer.rebalance(address(v), s, s, 0.25e18, 0.25e18);
        vm.expectRevert(BasketRebalancer.BadLegs.selector);
        rebalancer.rebalance(address(v), s, 7, 0.25e18, 0.2e8);
        vm.expectRevert(BasketRebalancer.BadLegs.selector);
        rebalancer.rebalance(address(v), s, b, 100e18, 0.2e8); // more than the basket holds
        vm.stopPrank();
    }

    function test_discountCappedAtOnePercent() public {
        vm.expectRevert(abi.encodeWithSelector(BasketRebalancer.DiscountTooHigh.selector, uint16(101)));
        rebalancer.setDiscountBps(101);
        rebalancer.setDiscountBps(100);
        assertEq(rebalancer.discountBps(), 100);
    }

    function test_keeperGetsWhatWasSold() public {
        BasketVault v = create(BasketVault.Mode.REBALANCER);
        drift();
        uint256 s = idx(v, nvda);
        uint256 b = idx(v, msft);
        uint256 nv = nvda.balanceOf(keeper);
        uint256 ms = msft.balanceOf(keeper);
        vm.prank(keeper);
        rebalancer.rebalance(address(v), s, b, 0.25e18, 0.2e8);
        assertEq(nvda.balanceOf(keeper), nv + 0.25e18);
        assertEq(msft.balanceOf(keeper), ms - 0.2e8);
        assertEq(nvda.balanceOf(address(rebalancer)), 0);
        assertEq(msft.balanceOf(address(rebalancer)), 0);
    }

    function test_redeemAfterRebalanceGetsTheNewMix() public {
        BasketVault v = create(BasketVault.Mode.REBALANCER);
        drift();
        uint256 s = idx(v, nvda);
        uint256 b = idx(v, msft);
        vm.prank(keeper);
        rebalancer.rebalance(address(v), s, b, 0.25e18, 0.2e8);
        uint256 shares = v.balanceOf(kemi);
        uint256[] memory mins = new uint256[](3);
        uint256 msftBefore = msft.balanceOf(kemi);
        vm.prank(kemi);
        v.redeem(shares, kemi, mins);
        // kemi held all but the dead shares, so gets nearly all the MSFT, now 0.8 of it
        assertGt(msft.balanceOf(kemi) - msftBefore, 0.79e8);
    }

    function test_balancedCreationNeedsLive() public {
        factory.setRebalancer(address(0));
        assertEq(factory.rebalancer(), address(0));
        vm.expectRevert(BasketFactory.ModeNotLive.selector);
        this.createExternal();
    }

    function createExternal() external returns (BasketVault) {
        return create(BasketVault.Mode.REBALANCER);
    }

    /// Audit 24 Dec: an EOA set as rebalancer took $480 of a $1,000 basket for 1 wei. The basket now
    /// holds its own floor: what comes in is worth 99% of what goes out at the adapter.
    function test_a_rogue_rebalancer_cannot_take_a_holding_for_nothing() public {
        BasketVault v = create(BasketVault.Mode.REBALANCER);
        factory.setRebalancer(address(0));
        factory.setRebalancer(mallory); // from none: immediate
        address[] memory ts = v.tokens();
        uint256 iN;
        uint256 iA;
        for (uint256 i; i < 3; ++i) {
            if (ts[i] == address(nvda)) iN = i;
            if (ts[i] == address(amd)) iA = i;
        }
        uint256 heldN = v.held(address(nvda));
        vm.startPrank(mallory);
        nvda.approve(address(v), type(uint256).max);
        amd.approve(address(v), type(uint256).max);
        vm.expectRevert();
        v.rebalance(iN, iA, heldN, 1); // all the NVDA for 1 wei of AMD
        // fair value in (NVDA $200, AMD $150): 2 NVDA for 2.6667 AMD passes; 2.6 AMD (2.5% short) doesn't
        vm.expectRevert();
        v.rebalance(iN, iA, 2e18, 2.6e18);
        v.rebalance(iN, iA, 2e18, 2.6667e18);
        vm.stopPrank();
    }

    /// Audit 24 Dec: swapping one rebalancer for another waits two days, so holders can see it coming.
    function test_replacing_the_rebalancer_waits_two_days() public {
        factory.setRebalancer(mallory);
        assertEq(factory.rebalancer(), address(rebalancer), "not swapped yet");
        assertEq(factory.pendingRebalancer(), mallory);
        vm.expectRevert(BasketFactory.RebalancerNotDue.selector);
        factory.acceptRebalancer();
        vm.warp(block.timestamp + 2 days);
        vm.prank(kemi);
        vm.expectRevert();
        factory.acceptRebalancer();
        factory.acceptRebalancer();
        assertEq(factory.rebalancer(), mallory);
        // turning Balanced off is immediate
        factory.setRebalancer(address(0));
        assertEq(factory.rebalancer(), address(0));
    }
}
