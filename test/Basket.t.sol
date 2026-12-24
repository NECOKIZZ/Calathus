// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {BasketFactory} from "../contracts/BasketFactory.sol";
import {BasketVault} from "../contracts/BasketVault.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {MockStock} from "../contracts/mocks/MockStock.sol";
import {MockSettledOutcome} from "../contracts/mocks/MockSettledOutcome.sol";
import {MockPriceAdapter} from "../contracts/mocks/MockPriceAdapter.sol";

/// Spec v1 §3: creating a basket, minting and redeeming in kind, paused and blocked tokens.
contract BasketTest is Test {
    BasketFactory factory;
    MockPriceAdapter prices;
    MockStock nvda;
    MockStock msft;
    MockStock avgo;
    MockStock amd;
    MockStock spy; //  a fund, 6 decimals
    MockStock btc; //  crypto
    MockStock tqqq; // never allowlisted (leveraged fund)

    address kemi = makeAddr("kemi"); //   creator
    address tolu = makeAddr("tolu"); //   holder
    address ada = makeAddr("ada"); //     another holder

    function setUp() public {
        prices = new MockPriceAdapter();
        factory = new BasketFactory(address(this), prices);
        // Fresh HYPE price: creation reverts while unset/stale. $40 keeps the
        // 1-HYPE leg under the $48 seed target the Variants tests exercise.
        factory.setHypePriceUsd18(40e18);
        nvda = stock("NVIDIA", "NVDAB", 18, 200e18, BasketFactory.Kind.STOCK);
        msft = stock("Microsoft", "MSFTB", 18, 500e18, BasketFactory.Kind.STOCK);
        avgo = stock("Broadcom", "AVGOB", 18, 350e18, BasketFactory.Kind.STOCK);
        amd = stock("AMD", "AMDB", 18, 150e18, BasketFactory.Kind.STOCK);
        spy = stock("S&P 500", "SPYB", 6, 700e18, BasketFactory.Kind.FUND);
        btc = stock("Bitcoin", "BTCB", 18, 100_000e18, BasketFactory.Kind.CRYPTO);
        tqqq = new MockStock("ProShares 3x QQQ", "TQQQB", 18);
        prices.set(address(tqqq), 90e18);
    }

    // ------------------------------------------------------------------ helpers
    function stock(string memory n, string memory s, uint8 d, uint256 px, BasketFactory.Kind k)
        internal
        returns (MockStock t)
    {
        t = new MockStock(n, s, d);
        prices.set(address(t), px);
        factory.setToken(address(t), k, true);
        address[3] memory who = [kemi, tolu, ada];
        for (uint256 i; i < 3; ++i) {
            t.mint(who[i], 1_000_000 * 10 ** d);
            vm.prank(who[i]);
            t.approve(address(factory), type(uint256).max);
        }
    }

    /// Sorts tokens (and their weights) ascending, and works out seed amounts worth `usd` in those weights.
    function params(MockStock[] memory ts, uint16[] memory ws, uint256 usd)
        internal
        view
        returns (BasketFactory.NewBasket memory p)
    {
        uint256 n = ts.length;
        for (uint256 i; i < n; ++i) {
            for (uint256 j = i + 1; j < n; ++j) {
                if (address(ts[j]) < address(ts[i])) {
                    (ts[i], ts[j]) = (ts[j], ts[i]);
                    (ws[i], ws[j]) = (ws[j], ws[i]);
                }
            }
        }
        p.name = "AI Kings";
        p.symbol = "AIK";

        p.thesis = "A test thesis: these stocks belong together for reasons this test does not need to argue.";
        p.tokens = new address[](n);
        p.weightsBps = ws;
        p.seedAmounts = new uint256[](n);
        for (uint256 i; i < n; ++i) {
            p.tokens[i] = address(ts[i]);
            uint256 px = prices.price(address(ts[i]));
            p.seedAmounts[i] = usd * ws[i] / 10_000 * 10 ** ts[i].decimals() / px;
        }
        p.mode = BasketVault.Mode.RIDER;
    }

    function aiKings(uint256 usd) internal view returns (BasketFactory.NewBasket memory) {
        MockStock[] memory ts = new MockStock[](4);
        (ts[0], ts[1], ts[2], ts[3]) = (nvda, msft, avgo, amd);
        uint16[] memory ws = new uint16[](4);
        (ws[0], ws[1], ws[2], ws[3]) = (3000, 2500, 2500, 2000);
        return params(ts, ws, usd);
    }

    function create(BasketFactory.NewBasket memory p) internal returns (BasketVault v) {
        vm.prank(kemi);
        v = BasketVault(factory.createBasket(p));
    }

    function approveAll(BasketVault v, address who) internal {
        address[] memory ts = v.tokens();
        vm.startPrank(who);
        for (uint256 i; i < ts.length; ++i) {
            MockStock(ts[i]).approve(address(v), type(uint256).max);
        }
        vm.stopPrank();
    }

    function maxes(uint256 n) internal pure returns (uint256[] memory a) {
        a = new uint256[](n);
        for (uint256 i; i < n; ++i) a[i] = type(uint256).max;
    }

    function zeros(uint256 n) internal pure returns (uint256[] memory) {
        return new uint256[](n);
    }

    function indexOf(BasketVault v, address t) internal view returns (uint256) {
        address[] memory ts = v.tokens();
        for (uint256 i; i < ts.length; ++i) if (ts[i] == t) return i;
        revert("not in basket");
    }

    // ------------------------------------------------------------------ creating
    function test_create_seed_100_dollars_gives_10_shares_at_10_dollars() public {
        BasketFactory.NewBasket memory p = aiKings(100e18);
        BasketVault v = create(p);
        assertApproxEqAbs(v.totalSupply(), 10e18, 1e12, "10 shares");
        assertEq(v.balanceOf(v.DEAD()), 1e15, "dead shares");
        assertEq(v.balanceOf(kemi), v.totalSupply() - 1e15);
        uint256[] memory h = v.holdings();
        for (uint256 i; i < 4; ++i) {
            assertEq(h[i], p.seedAmounts[i], "holds the seed");
            assertEq(MockStock(p.tokens[i]).balanceOf(address(v)), p.seedAmounts[i]);
        }
        assertEq(factory.basketCount(), 1);
        assertTrue(factory.isBasket(address(v)));
        assertEq(v.creator(), kemi);
    }

    function test_basket_is_a_clone_that_cannot_be_initialized_again() public {
        BasketFactory.NewBasket memory p = aiKings(100e18);
        BasketVault v = create(p);
        assertEq(v.name(), p.name, "name");
        assertEq(v.symbol(), p.symbol, "symbol");
        assertEq(v.factory(), address(factory), "factory");
        assertEq(v.thesis(), p.thesis, "thesis");
        assertLt(address(v).code.length, 100, "a minimal clone, not a full vault");
        vm.expectRevert(BasketVault.AlreadyInitialized.selector);
        v.initialize("x", "x", p.tokens, p.weightsBps, address(this), 0, BasketVault.Mode.RIDER, "x");
        // the shared implementation can never become a basket itself
        BasketVault impl = BasketVault(factory.vaultImplementation());
        vm.expectRevert(BasketVault.AlreadyInitialized.selector);
        impl.initialize("x", "x", p.tokens, p.weightsBps, address(this), 0, BasketVault.Mode.RIDER, "x");
    }

    function test_create_costs_well_under_a_small_block() public {
        BasketFactory.NewBasket memory p = aiKings(100e18);
        uint256 g = gasleft();
        create(p);
        uint256 used = g - gasleft();
        emit log_named_uint("gas for a 4-stock create, seed transfers included", used);
        assertLt(used, 1_500_000, "fits HyperEVM's 2M small block with room for a zap's swaps");
    }

    function test_create_reverts_when_hype_price_unset_or_stale_until_refreshed() public {
        BasketFactory.NewBasket memory p = aiKings(100e18);
        factory.setHypePriceUsd18(0);
        vm.prank(kemi);
        vm.expectRevert(BasketFactory.HypePriceStale.selector);
        factory.createBasket(p);

        factory.setHypePriceUsd18(66.47e18);
        assertEq(factory.hypePriceUpdatedAt(), block.timestamp);
        vm.warp(block.timestamp + 1 days + 1);
        vm.prank(kemi);
        vm.expectRevert(BasketFactory.HypePriceStale.selector);
        factory.createBasket(p);

        factory.setHypePriceUsd18(66.47e18);
        create(p);
        assertEq(factory.basketCount(), 1);
    }

    function test_rules_token_count() public {
        // Two holdings is the least: one is refused.
        MockStock[] memory one = new MockStock[](1);
        one[0] = nvda;
        uint16[] memory w1 = new uint16[](1);
        w1[0] = 10_000;
        BasketFactory.NewBasket memory p = params(one, w1, 100e18);
        vm.prank(kemi);
        vm.expectRevert(abi.encodeWithSelector(BasketFactory.BadTokenCount.selector, 1));
        factory.createBasket(p);
    }

    function test_two_holdings_go_in_at_half_each() public {
        MockStock[] memory ts = new MockStock[](2);
        (ts[0], ts[1]) = (nvda, msft);
        uint16[] memory ws = new uint16[](2);
        (ws[0], ws[1]) = (5000, 5000);
        BasketVault v = create(params(ts, ws, 100e18));
        assertEq(v.tokens().length, 2);

        // with two holdings the 50% cap leaves only an even split
        (ws[0], ws[1]) = (6000, 4000);
        BasketFactory.NewBasket memory q = params(ts, ws, 100e18);
        vm.prank(kemi);
        vm.expectRevert(abi.encodeWithSelector(BasketFactory.BadWeight.selector, 0, 6000));
        factory.createBasket(q);
    }

    function test_rules_sorted_and_no_duplicates() public {
        BasketFactory.NewBasket memory p = aiKings(100e18);
        (p.tokens[0], p.tokens[1]) = (p.tokens[1], p.tokens[0]);
        vm.prank(kemi);
        vm.expectRevert(abi.encodeWithSelector(BasketFactory.NotSorted.selector, 1));
        factory.createBasket(p);

        p = aiKings(100e18);
        p.tokens[1] = p.tokens[0];
        vm.prank(kemi);
        vm.expectRevert(abi.encodeWithSelector(BasketFactory.NotSorted.selector, 1));
        factory.createBasket(p);
    }

    function test_rules_leveraged_fund_not_allowlisted() public {
        MockStock[] memory ts = new MockStock[](4);
        (ts[0], ts[1], ts[2], ts[3]) = (nvda, msft, avgo, tqqq);
        uint16[] memory ws = new uint16[](4);
        (ws[0], ws[1], ws[2], ws[3]) = (2500, 2500, 2500, 2500);
        BasketFactory.NewBasket memory p = params(ts, ws, 100e18);
        vm.prank(kemi);
        vm.expectRevert(abi.encodeWithSelector(BasketFactory.NotAllowed.selector, address(tqqq)));
        factory.createBasket(p);
    }

    function test_rules_weights() public {
        MockStock[] memory ts = new MockStock[](4);
        (ts[0], ts[1], ts[2], ts[3]) = (nvda, msft, avgo, amd);
        uint16[] memory ws = new uint16[](4);
        (ws[0], ws[1], ws[2], ws[3]) = (5100, 2000, 2000, 900); // one over 50%
        {
            BasketFactory.NewBasket memory q = params(ts, ws, 100e18);
            vm.prank(kemi);
            vm.expectPartialRevert(BasketFactory.BadWeight.selector);
            factory.createBasket(q);
        }

        (ts[0], ts[1], ts[2], ts[3]) = (nvda, msft, avgo, amd);
        (ws[0], ws[1], ws[2], ws[3]) = (4000, 3000, 2600, 400); // one under 5%
        {
            BasketFactory.NewBasket memory q = params(ts, ws, 100e18);
            vm.prank(kemi);
            vm.expectPartialRevert(BasketFactory.BadWeight.selector);
            factory.createBasket(q);
        }

        (ts[0], ts[1], ts[2], ts[3]) = (nvda, msft, avgo, amd);
        (ws[0], ws[1], ws[2], ws[3]) = (3000, 2500, 2500, 1900); // 99%
        {
            BasketFactory.NewBasket memory q = params(ts, ws, 100e18);
            vm.prank(kemi);
            vm.expectRevert(abi.encodeWithSelector(BasketFactory.WeightsNotFull.selector, 9900));
            factory.createBasket(q);
        }
    }

    function test_rules_crypto_slice_and_three_stocks() public {
        MockStock[] memory ts = new MockStock[](4);
        (ts[0], ts[1], ts[2], ts[3]) = (nvda, msft, avgo, btc);
        uint16[] memory ws = new uint16[](4);
        (ws[0], ws[1], ws[2], ws[3]) = (3000, 2500, 2000, 2500); // 25% crypto
        {
            BasketFactory.NewBasket memory q = params(ts, ws, 100e18);
            vm.prank(kemi);
            vm.expectRevert(abi.encodeWithSelector(BasketFactory.TooMuchCrypto.selector, 2500));
            factory.createBasket(q);
        }

        (ts[0], ts[1], ts[2], ts[3]) = (nvda, msft, avgo, btc);
        (ws[0], ws[1], ws[2], ws[3]) = (3000, 2500, 2500, 2000); // 20% crypto: fine
        create(params(ts, ws, 100e18));

        MockStock[] memory t3 = new MockStock[](3);
        (t3[0], t3[1], t3[2]) = (nvda, msft, btc);
        uint16[] memory w3 = new uint16[](3);
        (w3[0], w3[1], w3[2]) = (4000, 4000, 2000);
        // two stocks and 20% crypto: allowed now that two holdings is the least
        create(params(t3, w3, 100e18));
    }

    function test_rules_outcome_slice_5_each_10_together() public {
        MockStock yes = stock("BTC above 44,800: Yes", "yBTC", 6, 0.5e18, BasketFactory.Kind.OUTCOME);
        MockStock no = stock("BTC above 44,800: No", "nBTC", 6, 0.5e18, BasketFactory.Kind.OUTCOME);
        MockStock third = stock("ETH above 4,000: Yes", "yETH", 6, 0.4e18, BasketFactory.Kind.OUTCOME);
        factory.setRebalancer(address(this));

        MockStock[] memory ts = new MockStock[](4);
        uint16[] memory ws = new uint16[](4);
        BasketFactory.NewBasket memory q;

        // a Wild (Rider) basket takes one at 5%
        (ts[0], ts[1], ts[2], ts[3]) = (nvda, msft, avgo, yes);
        (ws[0], ws[1], ws[2], ws[3]) = (4000, 3000, 2500, 500);
        create(params(ts, ws, 300e18));

        // more than 5% in one outcome
        (ts[0], ts[1], ts[2], ts[3]) = (nvda, msft, avgo, yes);
        (ws[0], ws[1], ws[2], ws[3]) = (4000, 3000, 2400, 600);
        q = params(ts, ws, 300e18);
        q.mode = BasketVault.Mode.REBALANCER;
        uint256 at;
        for (uint256 i; i < 4; ++i) if (q.tokens[i] == address(yes)) at = i;
        vm.prank(kemi);
        vm.expectRevert(abi.encodeWithSelector(BasketFactory.BadWeight.selector, at, uint16(600)));
        factory.createBasket(q);

        // three outcomes at 5% is 15% together
        MockStock[] memory t5 = new MockStock[](5);
        uint16[] memory w5 = new uint16[](5);
        (t5[0], t5[1], t5[2], t5[3], t5[4]) = (nvda, msft, yes, no, third);
        (w5[0], w5[1], w5[2], w5[3], w5[4]) = (4500, 4000, 500, 500, 500);
        q = params(t5, w5, 300e18);
        q.mode = BasketVault.Mode.REBALANCER;
        vm.prank(kemi);
        vm.expectRevert(abi.encodeWithSelector(BasketFactory.TooMuchOutcome.selector, 1500));
        factory.createBasket(q);

        // two at 5% each in a Rebalancer basket: allowed
        (ts[0], ts[1], ts[2], ts[3]) = (nvda, msft, yes, no);
        (ws[0], ws[1], ws[2], ws[3]) = (5000, 4000, 500, 500);
        q = params(ts, ws, 300e18);
        q.mode = BasketVault.Mode.REBALANCER;
        BasketVault v = create(q);
        assertEq(v.tokens().length, 4);
    }

    function outcome(string memory sym, MockStock usdc_) internal returns (MockSettledOutcome o) {
        o = new MockSettledOutcome(sym, sym, IERC20(address(usdc_)));
        prices.set(address(o), 0.5e18);
        factory.setToken(address(o), BasketFactory.Kind.OUTCOME, true);
        address[3] memory who = [kemi, tolu, ada];
        for (uint256 i; i < 3; ++i) {
            o.mint(who[i], 1_000_000e6);
            vm.prank(who[i]);
            o.approve(address(factory), type(uint256).max);
        }
        usdc_.mint(address(o), 10_000_000e6); // the payout pool
    }

    /// nvda 50%, msft 40%, yes 5%, no 5%, as a Wild basket
    function outcomeBasket(MockSettledOutcome yes, MockSettledOutcome no) internal returns (BasketVault v) {
        MockStock[] memory ts = new MockStock[](4);
        uint16[] memory ws = new uint16[](4);
        (ts[0], ts[1], ts[2], ts[3]) = (nvda, msft, MockStock(address(yes)), MockStock(address(no)));
        (ws[0], ws[1], ws[2], ws[3]) = (5000, 4000, 500, 500);
        BasketFactory.NewBasket memory q = params(ts, ws, 300e18);
        v = create(q);
    }

    function test_settle_outcome_winner_becomes_cash_loser_drops_out() public {
        MockStock usdc = new MockStock("USD Coin", "USDC", 6);
        MockSettledOutcome yes = outcome("yBTC", usdc);
        MockSettledOutcome no = outcome("nBTC", usdc);
        BasketVault v = outcomeBasket(yes, no);
        uint256 yesHeld = v.held(address(yes));
        assertGt(yesHeld, 0);

        // not settled yet: refused
        vm.expectRevert(abi.encodeWithSelector(BasketVault.NotSettled.selector, address(yes)));
        v.settleOutcome(address(yes));
        // a stock isn't an outcome
        vm.expectRevert(abi.encodeWithSelector(BasketVault.NotOutcome.selector, address(nvda)));
        v.settleOutcome(address(nvda));

        yes.settle(1e18); // $1 a share
        no.settle(0);

        // anyone can settle; the winner turns into USDC that stays in the basket
        vm.prank(ada);
        uint256 usd = v.settleOutcome(address(yes));
        assertEq(usd, yesHeld, "1 share = $1, both 6 decimals");
        assertEq(v.cash(), address(usdc));
        assertEq(v.held(address(usdc)), usd);
        assertEq(v.held(address(yes)), 0);
        assertEq(usdc.balanceOf(address(v)), usd);
        assertEq(v.tokenCount(), 4, "cash takes the winner's place");

        // the loser pays nothing and leaves the holdings
        assertEq(v.settleOutcome(address(no)), 0);
        assertEq(v.tokenCount(), 3);
        address[] memory ts = v.tokens();
        uint16[] memory ws = v.weights();
        uint256 sum;
        for (uint256 i; i < ts.length; ++i) {
            assertTrue(ts[i] != address(yes) && ts[i] != address(no));
            if (ts[i] == address(usdc)) assertEq(ws[i], 0, "cash waits at weight 0 for the rebalance");
            sum += ws[i];
        }
        assertEq(sum, 9000);

        // mints and redeems keep working with the cash as a holding
        approveAll(v, tolu);
        vm.prank(tolu);
        usdc.mint(tolu, 1_000e6);
        vm.prank(tolu);
        v.mint(1e18, tolu, maxes(3));
        uint256 before = usdc.balanceOf(tolu);
        vm.prank(tolu);
        v.redeem(1e18, tolu, zeros(3));
        assertGt(usdc.balanceOf(tolu), before, "redeem pays your share of the cash");
    }

    function test_rules_fund_with_6_decimals_counts_as_a_stock() public {
        MockStock[] memory ts = new MockStock[](3);
        (ts[0], ts[1], ts[2]) = (nvda, msft, spy);
        uint16[] memory ws = new uint16[](3);
        (ws[0], ws[1], ws[2]) = (3000, 2000, 5000);
        // Smallest weight 20% sets the seed target at $12 / 20% = $60.
        BasketVault v = create(params(ts, ws, 100e18));
        assertApproxEqAbs(v.totalSupply(), 10e18, 1e14, "$100 -> 10 shares (6-decimal rounding)");
    }

    function test_rules_name_fee_and_mode() public {
        BasketFactory.NewBasket memory p = aiKings(100e18);
        p.name = "A name that is far too long for a basket token";
        vm.prank(kemi);
        vm.expectRevert(BasketFactory.BadName.selector);
        factory.createBasket(p);

        p = aiKings(100e18);
        p.creatorFeeBps = 51;
        vm.prank(kemi);
        vm.expectRevert(abi.encodeWithSelector(BasketFactory.CreatorFeeTooHigh.selector, 51));
        factory.createBasket(p);

        p = aiKings(100e18);
        p.mode = BasketVault.Mode.REBALANCER;
        vm.prank(kemi);
        vm.expectRevert(BasketFactory.ModeNotLive.selector);
        factory.createBasket(p);
    }

    function test_seed_must_be_10_dollars_and_match_weights() public {
        {
            BasketFactory.NewBasket memory q = aiKings(9e18);
            vm.prank(kemi);
            vm.expectPartialRevert(BasketFactory.SeedTooSmall.selector);
            factory.createBasket(q);
        }

        BasketFactory.NewBasket memory p = aiKings(100e18);
        p.seedAmounts[0] = p.seedAmounts[0] * 13 / 10; // this token's real weight is now ~6 points off
        vm.prank(kemi);
        vm.expectPartialRevert(BasketFactory.SeedOffWeights.selector);
        factory.createBasket(p);

        prices.setBad(address(nvda), true);
        {
            BasketFactory.NewBasket memory q = aiKings(100e18);
            vm.prank(kemi);
            vm.expectRevert(abi.encodeWithSelector(BasketFactory.NoPrice.selector, address(nvda)));
            factory.createBasket(q);
        }
    }

    function test_near_clone_refused_ten_percent_apart_allowed() public {
        BasketVault first = create(aiKings(100e18));
        MockStock[] memory ts = new MockStock[](4);
        uint16[] memory ws = new uint16[](4);

        // 35/25/25/15 vs 30/25/25/20: 5% apart
        (ts[0], ts[1], ts[2], ts[3]) = (nvda, msft, avgo, amd);
        (ws[0], ws[1], ws[2], ws[3]) = (3500, 2500, 2500, 1500);
        {
            BasketFactory.NewBasket memory q = params(ts, ws, 100e18);
            vm.prank(kemi);
            vm.expectRevert(abi.encodeWithSelector(BasketFactory.BasketTooSimilar.selector, address(first), 500));
            factory.createBasket(q);
        }

        // 40/20/20/20: 10% apart
        (ts[0], ts[1], ts[2], ts[3]) = (nvda, msft, avgo, amd);
        (ws[0], ws[1], ws[2], ws[3]) = (4000, 2000, 2000, 2000);
        create(params(ts, ws, 100e18));
        assertEq(factory.basketsWith(factory.compositionOf(first.tokens())).length, 2);

        // a different set of tokens is never a clone
        MockStock[] memory t3 = new MockStock[](3);
        (t3[0], t3[1], t3[2]) = (nvda, msft, avgo);
        uint16[] memory w3 = new uint16[](3);
        (w3[0], w3[1], w3[2]) = (4000, 3000, 3000);
        create(params(t3, w3, 100e18));
    }

    function test_seed_short_transfer_refused() public {
        nvda.setFeeBps(100);
        {
            BasketFactory.NewBasket memory q = aiKings(100e18);
            vm.prank(kemi);
            vm.expectPartialRevert(BasketFactory.BadTransfer.selector);
            factory.createBasket(q);
        }
    }

    // ------------------------------------------------------------------ mint and redeem in kind
    function test_mint_in_kind_takes_current_proportions() public {
        BasketVault v = create(aiKings(100e18));
        uint256[] memory h = v.holdings();
        uint256 supply = v.totalSupply();
        approveAll(v, tolu);
        vm.prank(tolu);
        uint256[] memory paid = v.mint(supply / 10, tolu, maxes(4)); // +10%
        for (uint256 i; i < 4; ++i) {
            assertGe(paid[i] * 10, h[i], "at least 10% of each holding");
            assertLe(paid[i] * 10, h[i] + 10, "rounded up by at most 1 unit");
        }
        assertEq(v.balanceOf(tolu), supply / 10);
    }

    function test_mint_respects_max_amounts() public {
        BasketVault v = create(aiKings(100e18));
        approveAll(v, tolu);
        uint256[] memory need = v.previewMint(1e18);
        uint256[] memory cap = maxes(4);
        cap[2] = need[2] - 1;
        vm.prank(tolu);
        vm.expectRevert(abi.encodeWithSelector(BasketVault.TooMuch.selector, 2, need[2], need[2] - 1));
        v.mint(1e18, tolu, cap);
    }

    function test_redeem_in_kind_gives_your_share() public {
        BasketVault v = create(aiKings(100e18));
        approveAll(v, tolu);
        vm.prank(tolu);
        uint256[] memory paid = v.mint(2e18, tolu, maxes(4));
        vm.prank(tolu);
        uint256[] memory got = v.redeem(2e18, tolu, zeros(4));
        for (uint256 i; i < 4; ++i) {
            assertLe(got[i], paid[i], "never more than was put in");
            assertGe(got[i] + 2, paid[i], "rounding only");
        }
        assertEq(v.balanceOf(tolu), 0);
    }

    function test_redeem_min_amounts() public {
        BasketVault v = create(aiKings(100e18));
        uint256[] memory out = v.previewRedeem(1e18);
        uint256[] memory mins = zeros(4);
        mins[1] = out[1] + 1;
        vm.prank(kemi);
        vm.expectRevert(abi.encodeWithSelector(BasketVault.TooLittle.selector, 1, out[1], out[1] + 1));
        v.redeem(1e18, kemi, mins);
    }

    function test_creator_can_redeem_everything_but_dead_shares_keep_the_basket_alive() public {
        BasketVault v = create(aiKings(100e18));
        uint256 all = v.balanceOf(kemi);
        vm.prank(kemi);
        v.redeem(all, kemi, zeros(4));
        assertEq(v.totalSupply(), 1e15);
        uint256[] memory h = v.holdings();
        for (uint256 i; i < 4; ++i) assertGt(h[i], 0, "dead shares still hold a little of each");
        // and the basket can be minted again at the same proportions
        approveAll(v, tolu);
        vm.prank(tolu);
        v.mint(1e18, tolu, maxes(4));
    }

    function test_paused_token_is_set_aside_not_blocking() public {
        BasketVault v = create(aiKings(100e18));
        uint256 iN = indexOf(v, address(nvda));
        nvda.setPaused(true);
        uint256 msftBefore = msft.balanceOf(tolu);
        vm.prank(kemi);
        v.transfer(tolu, 1e18);
        vm.prank(tolu);
        uint256[] memory got = v.redeem(1e18, tolu, zeros(4));
        assertGt(msft.balanceOf(tolu), msftBefore, "the other tokens arrive");
        assertEq(v.owed(tolu, address(nvda)), got[iN], "NVDA set aside for Tolu");
        assertEq(v.held(address(nvda)) + v.owedTotal(address(nvda)), nvda.balanceOf(address(v)));

        vm.prank(tolu);
        vm.expectRevert(bytes("paused"));
        v.claimOwed(address(nvda), tolu);

        nvda.setPaused(false);
        uint256 before = nvda.balanceOf(tolu);
        vm.prank(tolu);
        v.claimOwed(address(nvda), tolu);
        assertEq(nvda.balanceOf(tolu) - before, got[iN]);
        assertEq(v.owed(tolu, address(nvda)), 0);
        vm.prank(tolu);
        vm.expectRevert(BasketVault.NothingOwed.selector);
        v.claimOwed(address(nvda), tolu);
    }

    /// Montra composites' lesson (24 Dec): a holding whose token breaks (balanceOf reverts, transfers
    /// burn all gas) must not trap holders. redeemLeaving makes no call to it and sets its part aside.
    function test_a_broken_holding_can_be_left_behind_and_claimed_later() public {
        EvilStock evil = new EvilStock("Broken Co", "BRK", 18);
        prices.set(address(evil), 100e18);
        factory.setToken(address(evil), BasketFactory.Kind.STOCK, true);
        evil.mint(kemi, 1_000_000e18);
        vm.prank(kemi);
        evil.approve(address(factory), type(uint256).max);
        MockStock[] memory ts = new MockStock[](3);
        uint16[] memory ws = new uint16[](3);
        (ts[0], ts[1], ts[2]) = (nvda, msft, MockStock(address(evil)));
        (ws[0], ws[1], ws[2]) = (4000, 3000, 3000);
        BasketVault v = create(params(ts, ws, 100e18));
        uint256 iE = indexOf(v, address(evil));
        evil.setBroken(true);

        vm.prank(kemi);
        vm.expectRevert(); // a plain redeem still calls the broken token and runs out of gas
        v.redeem{gas: 3_000_000}(1e18, kemi, zeros(3));

        vm.prank(kemi);
        vm.expectRevert(BasketVault.LengthMismatch.selector);
        v.redeemLeaving(1e18, kemi, zeros(3), 1 << 3); // no holding 3

        uint256 msftBefore = msft.balanceOf(kemi);
        vm.prank(kemi);
        uint256[] memory got = v.redeemLeaving{gas: 3_000_000}(1e18, kemi, zeros(3), 1 << iE);
        assertGt(msft.balanceOf(kemi), msftBefore, "the working holdings arrive");
        assertEq(v.owed(kemi, address(evil)), got[iE], "the broken part is set aside, not lost");

        evil.setBroken(false);
        uint256 before = evil.balanceOf(kemi);
        vm.prank(kemi);
        v.claimOwed(address(evil), kemi);
        assertEq(evil.balanceOf(kemi) - before, got[iE]);
        assertEq(v.held(address(evil)) + v.owedTotal(address(evil)), evil.balanceOf(address(v)));
    }

    function test_blocked_receiver_is_set_aside_and_can_claim_elsewhere() public {
        BasketVault v = create(aiKings(100e18));
        amd.setBlocked(tolu, true);
        vm.prank(kemi);
        v.transfer(tolu, 1e18);
        vm.prank(tolu);
        uint256[] memory got = v.redeem(1e18, tolu, zeros(4));
        uint256 iA = indexOf(v, address(amd));
        assertEq(v.owed(tolu, address(amd)), got[iA]);
        vm.prank(tolu);
        v.claimOwed(address(amd), ada); // to a wallet the issuer doesn't block
        assertEq(amd.balanceOf(ada), 1_000_000e18 + got[iA]);
    }

    function test_paused_token_stops_mints() public {
        BasketVault v = create(aiKings(100e18));
        approveAll(v, tolu);
        avgo.setPaused(true);
        vm.prank(tolu);
        vm.expectRevert(bytes("paused"));
        v.mint(1e18, tolu, maxes(4));
    }

    function test_delisted_token_stops_mints_not_redeems() public {
        BasketVault v = create(aiKings(100e18));
        approveAll(v, tolu);
        factory.setToken(address(msft), BasketFactory.Kind.STOCK, false);
        vm.prank(tolu);
        vm.expectRevert(abi.encodeWithSelector(BasketVault.NotMintable.selector, address(msft)));
        v.mint(1e18, tolu, maxes(4));
        vm.prank(kemi);
        v.redeem(1e18, kemi, zeros(4));
    }

    function test_redeem_never_needs_a_price() public {
        BasketVault v = create(aiKings(100e18));
        approveAll(v, tolu);
        prices.setBad(address(nvda), true);
        prices.setBad(address(msft), true);
        vm.prank(tolu);
        v.mint(1e18, tolu, maxes(4));
        vm.prank(tolu);
        v.redeem(1e18, tolu, zeros(4));
    }

    function test_fee_on_transfer_refused_at_mint() public {
        BasketVault v = create(aiKings(100e18));
        approveAll(v, tolu);
        avgo.setFeeBps(50);
        vm.prank(tolu);
        vm.expectPartialRevert(BasketVault.BadTransfer.selector);
        v.mint(1e18, tolu, maxes(4));
    }

    function test_donations_change_nothing() public {
        BasketVault v = create(aiKings(100e18));
        uint256[] memory before = v.previewRedeem(1e18);
        vm.prank(ada);
        nvda.transfer(address(v), 1000e18);
        uint256[] memory afterDonation = v.previewRedeem(1e18);
        for (uint256 i; i < 4; ++i) assertEq(before[i], afterDonation[i]);
    }

    function test_issuer_burn_from_the_vault_is_shared_by_all_holders() public {
        BasketVault v = create(aiKings(100e18));
        approveAll(v, tolu);
        uint256 supply = v.totalSupply();
        vm.prank(tolu);
        v.mint(supply, tolu, maxes(4)); // Tolu now holds about half
        uint256 iN = indexOf(v, address(nvda));
        uint256 before = v.held(address(nvda));
        nvda.adminBurn(address(v), before / 10); // the issuer takes 10% of the vault's NVDA
        uint256 kShares = v.balanceOf(kemi);
        uint256[] memory kemiOut = v.previewRedeem(kShares);
        vm.prank(kemi);
        uint256[] memory got = v.redeem(kShares, kemi, zeros(4));
        assertLt(got[iN], kemiOut[iN], "the loss is shared");
        assertApproxEqRel(got[iN], kemiOut[iN] * 9 / 10, 1e14, "Kemi loses 10% of her NVDA, not more");
        uint256 tShares = v.balanceOf(tolu);
        vm.prank(tolu);
        uint256[] memory tGot = v.redeem(tShares, tolu, zeros(4));
        assertGt(tGot[iN], 0, "Tolu can still redeem");
        assertEq(v.owed(tolu, address(nvda)), 0, "nothing stuck");
        assertGe(nvda.balanceOf(address(v)), v.held(address(nvda)), "solvent again");
    }

    function test_sync_never_counts_donations() public {
        BasketVault v = create(aiKings(100e18));
        uint256 h = v.held(address(nvda));
        vm.prank(ada);
        nvda.transfer(address(v), 5e18);
        v.sync();
        assertEq(v.held(address(nvda)), h);
    }

    function test_only_factory_seeds_once() public {
        BasketVault v = create(aiKings(100e18));
        vm.expectRevert(BasketVault.NotFactory.selector);
        v.seed(zeros(4), 1e18, address(this));
    }

    function test_zero_and_length_checks() public {
        BasketVault v = create(aiKings(100e18));
        vm.expectRevert(BasketVault.ZeroShares.selector);
        v.mint(0, tolu, maxes(4));
        vm.expectRevert(BasketVault.LengthMismatch.selector);
        v.mint(1, tolu, maxes(3));
        vm.expectRevert(BasketVault.ZeroShares.selector);
        v.redeem(0, tolu, zeros(4));
    }

    // ------------------------------------------------------------------ fuzz
    /// A mint followed by a redeem of the same shares never pays out more than went in.
    function testFuzz_round_trip_never_profits(uint96 sharesRaw) public {
        BasketVault v = create(aiKings(100e18));
        uint256 shares = bound(uint256(sharesRaw), 1, 1_000e18);
        approveAll(v, tolu);
        vm.prank(tolu);
        uint256[] memory paid = v.mint(shares, tolu, maxes(4));
        vm.prank(tolu);
        uint256[] memory got = v.redeem(shares, tolu, zeros(4));
        for (uint256 i; i < 4; ++i) assertLe(got[i], paid[i]);
    }

    /// Random mints and redeems by three people: what one share holds never goes down, and the vault
    /// always holds every token it owes.
    function testFuzz_share_value_never_falls(uint256 seedRand) public {
        BasketVault v = create(aiKings(100e18));
        address[3] memory who = [kemi, tolu, ada];
        approveAll(v, kemi);
        approveAll(v, tolu);
        approveAll(v, ada);
        address[] memory ts = v.tokens();
        uint256[] memory perShare = new uint256[](4);
        for (uint256 i; i < 4; ++i) perShare[i] = v.held(ts[i]) * 1e36 / v.totalSupply();

        for (uint256 step; step < 40; ++step) {
            uint256 r = uint256(keccak256(abi.encode(seedRand, step)));
            address u = who[r % 3];
            if ((r >> 8) % 2 == 0) {
                uint256 s = 1 + (r >> 16) % 50e18;
                vm.prank(u);
                v.mint(s, u, maxes(4));
            } else {
                uint256 bal = v.balanceOf(u);
                if (bal == 0) continue;
                uint256 s = 1 + (r >> 16) % bal;
                if ((r >> 200) % 7 == 0) nvda.setPaused(true); // sometimes a token is paused
                vm.prank(u);
                v.redeem(s, u, zeros(4));
                nvda.setPaused(false);
            }
            for (uint256 i; i < 4; ++i) {
                uint256 nowPer = v.held(ts[i]) * 1e36 / v.totalSupply();
                assertGe(nowPer, perShare[i], "a share never holds less");
                perShare[i] = nowPer;
                assertGe(MockStock(ts[i]).balanceOf(address(v)), v.held(ts[i]) + v.owedTotal(ts[i]), "solvent");
            }
        }
    }
}

/// A stock whose issuer broke it: balanceOf reverts and every transfer burns all its gas.
contract EvilStock is MockStock {
    bool public broken;

    constructor(string memory n, string memory s_, uint8 d) MockStock(n, s_, d) {}

    function setBroken(bool b) external {
        broken = b;
    }

    function balanceOf(address a) public view override returns (uint256) {
        require(!broken, "broken");
        return super.balanceOf(a);
    }

    function transfer(address to, uint256 value) public override returns (bool) {
        if (broken) {
            while (true) {}
        }
        return super.transfer(to, value);
    }
}
