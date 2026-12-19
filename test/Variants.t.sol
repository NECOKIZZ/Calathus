// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {BasketTest} from "./Basket.t.sol";
import {BasketFactory} from "../contracts/BasketFactory.sol";
import {BasketVault} from "../contracts/BasketVault.sol";
import {MockStock} from "../contracts/mocks/MockStock.sol";

contract MockSeededInverse {
    function seeded() external pure returns (bool) { return true; }
}

/// The thesis every basket carries, and the fair cap on variations of the same stocks.
contract VariantsTest is BasketTest {
    function three(uint16 a, uint16 b, uint16 c, uint256 usd) internal view returns (BasketFactory.NewBasket memory) {
        MockStock[] memory ts = new MockStock[](3);
        (ts[0], ts[1], ts[2]) = (nvda, msft, amd);
        uint16[] memory ws = new uint16[](3);
        (ws[0], ws[1], ws[2]) = (a, b, c);
        return params(ts, ws, usd);
    }

    // ------------------------------------------------------------------ thesis
    function test_the_thesis_is_stored_in_the_basket() public {
        BasketFactory.NewBasket memory p = three(5000, 2500, 2500, 100e18);
        p.thesis = "AI needs chips, and chips need memory: the three companies that sell the shovels.";
        BasketVault v = create(p);
        assertEq(v.thesis(), p.thesis);
    }

    function test_a_thesis_is_required_and_bounded() public {
        BasketFactory.NewBasket memory p = three(5000, 2500, 2500, 100e18);
        p.thesis = "Number go up.";
        vm.prank(kemi);
        vm.expectRevert(abi.encodeWithSelector(BasketFactory.BadThesis.selector, 13));
        factory.createBasket(p);
        p.thesis = string(new bytes(1001));
        vm.prank(kemi);
        vm.expectRevert(abi.encodeWithSelector(BasketFactory.BadThesis.selector, 1001));
        factory.createBasket(p);
    }

    // ------------------------------------------------------------------ variations
    function test_each_variation_needs_double_the_seed() public {
        // Seed target for 25% smallest weight is $12 / 25% = $48, which is
        // above the variant-doubling minimum until the 4th variant ($80).
        create(three(5000, 2500, 2500, 50e18));
        assertEq(factory.minSeedFor(1), 20e18);
        BasketFactory.NewBasket memory p = three(2500, 5000, 2500, 25e18);
        vm.prank(kemi);
        vm.expectRevert();
        factory.createBasket(p);
        create(three(2500, 5000, 2500, 50e18));
        (uint256 live, uint256 next) = factory.variantsOf(p.tokens);
        assertEq(live, 2);
        assertEq(next, 40e18, "variant minimum for the 3rd is $40, seed target still $48");
        assertEq(factory.seedTargetFor(p.tokens, p.weightsBps), 48e18, "required = max(target, variant min)");
    }

    function test_at_most_five_variations() public {
        // five weightings, each at least 10% apart from the others, seeds doubling
        create(three(5000, 2500, 2500, 50e18));
        create(three(2500, 5000, 2500, 50e18));
        create(three(2500, 2500, 5000, 50e18));
        create(three(3400, 3300, 3300, 81e18));
        create(three(4000, 4000, 2000, 161e18));
        BasketFactory.NewBasket memory p = three(2000, 4000, 4000, 400e18); // distinct, rich, but a 6th
        vm.prank(kemi);
        vm.expectRevert(BasketFactory.TooManyVariants.selector);
        factory.createBasket(p);
    }

    function test_an_emptied_basket_frees_its_slot_and_its_weights() public {
        BasketVault v = create(three(5000, 2500, 2500, 50e18));
        // the creator redeems everything: only the dead shares stay
        uint256 mine = v.balanceOf(kemi);
        vm.prank(kemi);
        v.redeem(mine, kemi, new uint256[](3));
        (uint256 live, uint256 next) = factory.variantsOf(v.tokens());
        assertEq(live, 0);
        assertEq(next, 10e18, "variant minimum back to $10");
        // the same weights can be made again at the $48 seed target
        create(three(5000, 2500, 2500, 50e18));
    }

    function test_seed_target_rule_examples() public {
        factory.setHypePriceUsd18(66.47e18);
        MockSeededInverse live = new MockSeededInverse();
        factory.setToken(address(live), BasketFactory.Kind.INVERSE, true);
        factory.setToken(address(tqqq), BasketFactory.Kind.INVERSE, true); // not seeded: not live

        // 5 tokens at 20%, inverse already live: 1 HYPE wins.
        {
            address[] memory ts = new address[](5);
            uint16[] memory ws = new uint16[](5);
            ts[0] = address(live);
            for (uint256 i = 1; i < 5; ++i) ts[i] = address(nvda);
            for (uint256 i; i < 5; ++i) ws[i] = 2000;
            assertEq(factory.seedTargetFor(ts, ws), 66.47e18);
        }
        // 10 tokens, smallest weight 5%: $12 / 5% = $240 wins.
        {
            address[] memory ts = new address[](10);
            uint16[] memory ws = new uint16[](10);
            for (uint256 i; i < 10; ++i) { ts[i] = address(nvda); ws[i] = 1000; }
            ws[0] = 500; ws[1] = 1500;
            assertEq(factory.seedTargetFor(ts, ws), 240e18);
        }
        // An inverse token that isn't live adds nothing to the target: it can't go into a basket at all
        // (owner's decision, 19 Dec 2026), so the rules refuse it before any target is computed.
        {
            address[] memory ts = new address[](3);
            uint16[] memory ws = new uint16[](3);
            (ts[0], ts[1], ts[2]) = (address(tqqq), address(nvda), address(msft));
            (ws[0], ws[1], ws[2]) = (2000, 4000, 4000);
            for (uint256 i; i < 3; ++i) {
                for (uint256 k = i + 1; k < 3; ++k) {
                    if (ts[k] < ts[i]) (ts[i], ts[k], ws[i], ws[k]) = (ts[k], ts[i], ws[k], ws[i]);
                }
            }
            assertEq(factory.seedTargetFor(ts, ws), 66.47e18);
            BasketFactory.NewBasket memory p;
            p.name = "Unseeded";
            p.symbol = "UNS";
            p.thesis = "A test thesis: these stocks belong together for reasons this test does not need to argue.";
            p.tokens = ts;
            p.weightsBps = ws;
            p.seedAmounts = new uint256[](3);
            vm.expectRevert(abi.encodeWithSelector(BasketFactory.InverseNotLive.selector, address(tqqq)));
            factory.previewCreate(p);
        }
    }

    function test_seed_target_fixed_in_usd_at_creation() public {
        factory.setHypePriceUsd18(40e18);
        BasketVault v = create(three(5000, 2500, 2500, 50e18));
        assertEq(factory.basketSeedTargetUsd(address(v)), 48e18, "$12 / 25% smallest weight");
        factory.setHypePriceUsd18(100e18);
        assertEq(factory.basketSeedTargetUsd(address(v)), 48e18, "fixed at creation, HYPE move does not change it");
    }
}
