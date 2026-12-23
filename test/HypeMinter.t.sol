// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {HypeMinter} from "../contracts/HypeMinter.sol";
import {MockStock} from "../contracts/mocks/MockStock.sol";
import {MockV3Pool} from "../contracts/mocks/MockV3Pool.sol";
import {MockWrappedNative} from "../contracts/mocks/MockWrappedNative.sol";

/// Stands in for an iToken: mints one share per dollar, pulled from the caller.
contract FakeIToken is ERC20 {
    IERC20 immutable usdc;
    bool public closed;

    constructor(IERC20 usdc_) ERC20("iNVDA", "iNVDA") {
        usdc = usdc_;
    }

    function setClosed(bool c) external {
        closed = c;
    }

    function mint(uint256 usd, uint256 minShares, address receiver) external returns (uint256 shares) {
        require(!closed, "frozen");
        usdc.transferFrom(msg.sender, address(this), usd);
        shares = usd * 1e12;
        require(shares >= minShares, "min");
        _mint(receiver, shares);
    }
}

/// HyperEVM: buying an iToken with HYPE in one transaction.
contract HypeMinterTest is Test {
    HypeMinter minter;
    MockWrappedNative whype;
    MockStock usdc;
    MockV3Pool pool;
    FakeIToken inv;
    address tolu = makeAddr("tolu");

    function setUp() public {
        whype = new MockWrappedNative();
        usdc = new MockStock("USD Coin", "USDC", 6);
        // 1 WHYPE (1e18 raw) = 25 USDC (25e6 raw), 0.3% fee
        (address t0, address t1) =
            address(whype) < address(usdc) ? (address(whype), address(usdc)) : (address(usdc), address(whype));
        uint256 px = t0 == address(whype) ? 25e6 * 1e18 / 1e18 : 1e18 * 1e18 / 25e6;
        pool = new MockV3Pool(t0, t1, px, 30);
        usdc.mint(address(pool), 1_000_000e6);
        minter = new HypeMinter(address(this), address(whype), IERC20(address(usdc)));
        minter.setPool(address(pool));
        inv = new FakeIToken(IERC20(address(usdc)));
        minter.setListed(address(inv), true);
        vm.deal(tolu, 100 ether);
    }

    function test_buysWithHype() public {
        vm.prank(tolu);
        (uint256 usdcOut, uint256 shares) = minter.buyWithHype{value: 4 ether}(address(inv), 99e6, 99e18, tolu);
        assertEq(usdcOut, 99.7e6); // $100 less 0.3%
        assertEq(shares, 99.7e18);
        assertEq(inv.balanceOf(tolu), 99.7e18);
        assertEq(usdc.balanceOf(address(minter)), 0);
        assertEq(whype.balanceOf(address(minter)), 0);
    }

    function test_strayWhypeIsNotSweptToTheNextBuyer() public {
        // 5 WHYPE sent to the minter by mistake, then a partial fill
        vm.deal(address(this), 5 ether);
        whype.deposit{value: 5 ether}();
        whype.transfer(address(minter), 5 ether);
        pool.setFillBps(5000); // the pool takes half the HYPE
        vm.prank(tolu);
        minter.buyWithHype{value: 4 ether}(address(inv), 0, 0, tolu);
        assertEq(whype.balanceOf(tolu), 2 ether, "only this buy's unsold HYPE comes back");
        assertEq(whype.balanceOf(address(minter)), 5 ether, "the stray WHYPE stays put");
    }

    function test_priceLimitBuyMatchesThePlainBuy() public {
        vm.prank(tolu);
        (uint256 usdcOut, uint256 shares) = minter.buyWithHypeLimit{value: 4 ether}(address(inv), 99e6, 99e18, tolu, 0);
        assertEq(usdcOut, 99.7e6);
        assertEq(shares, 99.7e18);
    }

    function test_minUsdc() public {
        vm.prank(tolu);
        vm.expectRevert(abi.encodeWithSelector(HypeMinter.TooLittleUsdc.selector, uint256(99.7e6), uint256(100e6)));
        minter.buyWithHype{value: 4 ether}(address(inv), 100e6, 0, tolu);
    }

    function test_onlyListed() public {
        minter.setListed(address(inv), false);
        vm.prank(tolu);
        vm.expectRevert(abi.encodeWithSelector(HypeMinter.NotListed.selector, address(inv)));
        minter.buyWithHype{value: 4 ether}(address(inv), 0, 0, tolu);
    }

    function test_closedITokenKeepsYourHype() public {
        inv.setClosed(true);
        uint256 before = tolu.balance;
        vm.prank(tolu);
        vm.expectRevert();
        minter.buyWithHype{value: 4 ether}(address(inv), 0, 0, tolu);
        assertEq(tolu.balance, before);
    }

    function test_partialFillGivesTheRestBack() public {
        pool.setFillBps(5000);
        vm.prank(tolu);
        minter.buyWithHype{value: 4 ether}(address(inv), 0, 0, tolu);
        assertEq(whype.balanceOf(tolu), 2 ether);
        assertEq(whype.balanceOf(address(minter)), 0);
    }

    function test_greedyPoolRefused() public {
        pool.setGreedy(true);
        vm.prank(tolu);
        vm.expectRevert(HypeMinter.NotPool.selector);
        minter.buyWithHype{value: 4 ether}(address(inv), 0, 0, tolu);
    }

    function test_onlyTheActivePoolCallsBack() public {
        vm.expectRevert(HypeMinter.NotPool.selector);
        minter.uniswapV3SwapCallback(1, 0, "");
    }

    function test_poolMustBeWhypeUsdc() public {
        MockStock other = new MockStock("X", "X", 18);
        MockV3Pool bad = new MockV3Pool(address(other), address(usdc), 1e18, 30);
        vm.expectRevert(HypeMinter.BadPool.selector);
        minter.setPool(address(bad));
    }
}
