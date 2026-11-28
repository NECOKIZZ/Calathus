// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {BasketTest} from "./Basket.t.sol";
import {BasketFactory} from "../contracts/BasketFactory.sol";
import {BasketVault} from "../contracts/BasketVault.sol";
import {MockStock} from "../contracts/mocks/MockStock.sol";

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
        create(three(5000, 2500, 2500, 12e18)); //                 1st: $10 is enough
        assertEq(factory.minSeedFor(1), 20e18);
        BasketFactory.NewBasket memory p = three(2500, 5000, 2500, 15e18); // 2nd with $15: short of $20
        vm.prank(kemi);
        vm.expectRevert();
        factory.createBasket(p);
        create(three(2500, 5000, 2500, 25e18)); //                 2nd with $25: fine
        (uint256 live, uint256 next) = factory.variantsOf(p.tokens);
        assertEq(live, 2);
        assertEq(next, 40e18, "the 3rd needs $40");
    }

    function test_at_most_five_variations() public {
        // five weightings, each at least 10% apart from the others, seeds doubling
        create(three(5000, 2500, 2500, 11e18));
        create(three(2500, 5000, 2500, 21e18));
        create(three(2500, 2500, 5000, 41e18));
        create(three(3400, 3300, 3300, 81e18));
        create(three(4000, 4000, 2000, 161e18));
        BasketFactory.NewBasket memory p = three(2000, 4000, 4000, 400e18); // distinct, rich, but a 6th
        vm.prank(kemi);
        vm.expectRevert(BasketFactory.TooManyVariants.selector);
        factory.createBasket(p);
    }

    function test_an_emptied_basket_frees_its_slot_and_its_weights() public {
        BasketVault v = create(three(5000, 2500, 2500, 12e18));
        // the creator redeems everything: only the dead shares stay
        uint256 mine = v.balanceOf(kemi);
        vm.prank(kemi);
        v.redeem(mine, kemi, new uint256[](3));
        (uint256 live, uint256 next) = factory.variantsOf(v.tokens());
        assertEq(live, 0);
        assertEq(next, 10e18, "back to $10");
        // the same weights can be made again, for $10
        create(three(5000, 2500, 2500, 12e18));
    }
}
