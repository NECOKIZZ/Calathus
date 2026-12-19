// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {console} from "forge-std/console.sol";
import {BasketFactory} from "../../contracts/BasketFactory.sol";
import {BasketVault} from "../../contracts/BasketVault.sol";
import {MockPriceAdapter} from "../../contracts/mocks/MockPriceAdapter.sol";

interface IBStock {
    function balanceOf(address) external view returns (uint256);
    function approve(address, uint256) external returns (bool);
    function transfer(address, uint256) external returns (bool);
    function decimals() external view returns (uint8);
    function uiMultiplier() external view returns (uint256);
    function compliance() external view returns (address);
    function pauseManager() external view returns (address);
}

interface IRoles {
    function getRoleMemberCount(bytes32 role) external view returns (uint256);
    function getRoleMember(bytes32 role, uint256 i) external view returns (address);
    function grantRole(bytes32 role, address who) external;
    function DEFAULT_ADMIN_ROLE() external view returns (bytes32);
    function OPS_ROLE() external view returns (bytes32);
}

interface IPauseManager is IRoles {
    function pauseToken(address token) external;
    function unpauseToken(address token) external;
    function isTokenPaused(address token) external view returns (bool);
}

interface ICompliance is IRoles {
    function COMPLIANCE_ROLE() external view returns (bytes32);
    function addToBlocklist(address token, address[] calldata who) external;
    function removeFromBlocklist(address token, address[] calldata who) external;
    function blockedAddresses(address token, address who) external view returns (bool);
}

/// The basket on REAL bStocks, on a fork of BNB Chain mainnet. Run with:
///   FORK=true npx hardhat test solidity test/fork
contract RealBStocksForkTest is Test {
    address constant NVDAB = 0x02Fca66C1D1aFB4E2A7884261eB00F63598a7436;
    address constant MSFTB = 0x80106cb3EAD06659A5ad19DF39D9b4733863B9b0;
    address constant TSLAB = 0x5b1910eAaD6450E50f816082Aa078C41F10C292f;
    address constant AVGOB = 0x76682c454467b3A1150Ad8b6a92FC5eE2C21d7eD;

    bool forked;
    BasketFactory factory;
    MockPriceAdapter prices;
    BasketVault v;
    address kemi = makeAddr("kemi");
    address tolu = makeAddr("tolu");
    address ada = makeAddr("ada");
    address[] toks;

    function setUp() public {
        if (!vm.envOr("FORK", false)) return;
        vm.createSelectFork("bsc");
        forked = true;
        prices = new MockPriceAdapter();
        factory = new BasketFactory(address(this), prices);
        factory.setHypePriceUsd18(66.47e18);

        // ascending addresses: NVDAB < TSLAB < AVGOB < MSFTB
        toks = [NVDAB, TSLAB, AVGOB, MSFTB];
        // share prices (USD) from the ETF repo's 5 Oct snapshot; price per RAW token = share price × uiMultiplier
        uint256[4] memory sharePx = [uint256(235.28e18), 369.14e18, 355.45e18, 520.17e18];
        for (uint256 i; i < 4; ++i) {
            uint256 m = IBStock(toks[i]).uiMultiplier();
            prices.set(toks[i], sharePx[i] * m / 1e18);
            factory.setToken(toks[i], BasketFactory.Kind.STOCK, true);
            console.log("token", toks[i]);
            console.log("  uiMultiplier (1e18 = 1)", m);
            deal(toks[i], kemi, 10e18);
            deal(toks[i], tolu, 10e18);
            vm.prank(kemi);
            IBStock(toks[i]).approve(address(factory), type(uint256).max);
        }

        BasketFactory.NewBasket memory p;
        p.name = "AI Kings";
        p.symbol = "AIK";

        p.thesis = "A test thesis: these stocks belong together for reasons this test does not need to argue.";
        p.tokens = toks;
        p.weightsBps = new uint16[](4);
        (p.weightsBps[0], p.weightsBps[1], p.weightsBps[2], p.weightsBps[3]) = (3000, 2000, 2500, 2500);
        p.seedAmounts = new uint256[](4);
        for (uint256 i; i < 4; ++i) {
            (uint256 px,) = prices.priceOf(toks[i]);
            p.seedAmounts[i] = uint256(100e18) * p.weightsBps[i] / 10_000 * 1e18 / px; // $100 seed
        }
        p.mode = BasketVault.Mode.RIDER;
        vm.prank(kemi);
        v = BasketVault(factory.createBasket(p));

        vm.startPrank(tolu);
        for (uint256 i; i < 4; ++i) IBStock(toks[i]).approve(address(v), type(uint256).max);
        vm.stopPrank();
    }

    function member(IRoles c, bytes32 role) internal returns (address who) {
        if (c.getRoleMemberCount(role) > 0) return c.getRoleMember(role, 0);
        address admin = c.getRoleMember(c.DEFAULT_ADMIN_ROLE(), 0);
        who = makeAddr("issuer-ops");
        vm.prank(admin);
        c.grantRole(role, who);
    }

    function maxes() internal pure returns (uint256[] memory a) {
        a = new uint256[](4);
        for (uint256 i; i < 4; ++i) a[i] = type(uint256).max;
    }

    function test_real_basket_mint_and_redeem_in_kind() public {
        if (!forked) return;
        assertApproxEqAbs(v.totalSupply(), 10e18, 1e14, "$100 seed -> 10 shares");
        for (uint256 i; i < 4; ++i) {
            assertEq(IBStock(toks[i]).balanceOf(address(v)), v.held(toks[i]), "real bStocks inside");
        }
        vm.prank(tolu);
        uint256[] memory paid = v.mint(1e18, tolu, maxes());
        vm.prank(tolu);
        uint256[] memory got = v.redeem(1e18, tolu, new uint256[](4));
        for (uint256 i; i < 4; ++i) {
            assertLe(got[i], paid[i]);
            assertGe(got[i] + 2, paid[i]);
            assertEq(IBStock(toks[i]).balanceOf(tolu), 10e18 - paid[i] + got[i]);
        }
    }

    function test_real_issuer_pause_sets_the_token_aside() public {
        if (!forked) return;
        IPauseManager pm = IPauseManager(IBStock(NVDAB).pauseManager());
        address ops = member(pm, pm.OPS_ROLE());
        vm.prank(ops);
        pm.pauseToken(NVDAB);
        assertTrue(pm.isTokenPaused(NVDAB), "really paused");

        vm.prank(kemi);
        v.transfer(tolu, 1e18);
        uint256 msftBefore = IBStock(MSFTB).balanceOf(tolu);
        vm.prank(tolu);
        uint256[] memory got = v.redeem(1e18, tolu, new uint256[](4));
        assertGt(IBStock(MSFTB).balanceOf(tolu), msftBefore, "other stocks paid");
        assertEq(v.owed(tolu, NVDAB), got[0], "paused NVDAB set aside");

        // and nobody can mint while it's paused
        vm.prank(tolu);
        vm.expectRevert();
        v.mint(1e18, tolu, maxes());

        vm.prank(ops);
        pm.unpauseToken(NVDAB);
        uint256 before = IBStock(NVDAB).balanceOf(tolu);
        vm.prank(tolu);
        v.claimOwed(NVDAB, tolu);
        assertEq(IBStock(NVDAB).balanceOf(tolu) - before, got[0], "claimed after unpause");
    }

    function test_real_blocklisted_receiver_sets_the_token_aside() public {
        if (!forked) return;
        ICompliance c = ICompliance(IBStock(TSLAB).compliance());
        address officer = member(c, c.COMPLIANCE_ROLE());
        address[] memory who = new address[](1);
        who[0] = tolu;
        vm.prank(officer);
        c.addToBlocklist(TSLAB, who);
        assertTrue(c.blockedAddresses(TSLAB, tolu), "really blocked");

        vm.prank(kemi);
        v.transfer(tolu, 1e18);
        vm.prank(tolu);
        uint256[] memory got = v.redeem(1e18, tolu, new uint256[](4));
        assertEq(v.owed(tolu, TSLAB), got[1], "TSLAB set aside");
        vm.prank(tolu);
        v.claimOwed(TSLAB, ada);
        assertEq(IBStock(TSLAB).balanceOf(ada), got[1], "claimed to another wallet");
    }

    /// The risk in spec v1 §9.3: the issuer can block the basket contract itself.
    function test_real_blocklisted_vault_freezes_that_stock_only() public {
        if (!forked) return;
        ICompliance c = ICompliance(IBStock(AVGOB).compliance());
        address officer = member(c, c.COMPLIANCE_ROLE());
        address[] memory who = new address[](1);
        who[0] = address(v);
        vm.prank(officer);
        c.addToBlocklist(AVGOB, who);

        uint256 msftBefore = IBStock(MSFTB).balanceOf(kemi);
        vm.prank(kemi);
        uint256[] memory got = v.redeem(1e18, kemi, new uint256[](4));
        assertGt(IBStock(MSFTB).balanceOf(kemi), msftBefore, "the other three still come out");
        assertEq(v.owed(kemi, AVGOB), got[2], "AVGOB stuck inside, set aside for Kemi");
        vm.prank(tolu);
        vm.expectRevert();
        v.mint(1e18, tolu, maxes());
    }
}
