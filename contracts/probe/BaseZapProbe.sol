// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {BasketFactory} from "../BasketFactory.sol";
import {BasketVault} from "../BasketVault.sol";
import {ChainlinkPriceAdapter, IAggregatorV3} from "../ChainlinkPriceAdapter.sol";
import {ZapRouter, IPoolManager} from "../ZapRouter.sol";

/// @notice NOT deployed. Base's B20 stock tokens are chain precompiles a local fork can't run, so
/// `scripts/base-zap-probe.mjs` runs this as ONE read-only eth_call against Base mainnet, with this code
/// at a fresh address that is given USDC by state override. Inside the call it deploys the real
/// ChainlinkPriceAdapter, BasketFactory and ZapRouter, routes each stock through its real USDC pool,
/// creates a basket from USDC (zapCreate), buys more with USDC (zapIn) and sells it all (zapOut).
contract BaseZapProbe {
    address constant USDC = 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913;
    address constant POOL_MANAGER = 0x498581fF718922c3f8e6A244956aF099B2652b2b;

    /// @param toks   stock tokens, sorted ascending
    /// @param feeds  their Chainlink feeds
    /// @param pools  their v3-style USDC pools
    function run(address[] calldata toks, address[] calldata feeds, address[] calldata pools, uint256 createUsd, uint256 buyUsd)
        external
        returns (uint256[] memory out)
    {
        uint256 n = toks.length;
        out = new uint256[](16);
        ChainlinkPriceAdapter prices = new ChainlinkPriceAdapter(address(this));
        BasketFactory factory = new BasketFactory(address(this), prices);
        ZapRouter zap = new ZapRouter(address(this), IERC20(USDC), address(factory), IPoolManager(POOL_MANAGER), address(0xFEE));
        factory.setZapper(address(zap), true);
        for (uint256 i; i < n; ++i) {
            prices.setFeed(toks[i], IAggregatorV3(feeds[i]), 4 days, address(0), "");
            factory.setToken(toks[i], BasketFactory.Kind.STOCK, true);
            ZapRouter.Route[] memory r = new ZapRouter.Route[](1);
            r[0].pool = pools[i];
            zap.setRoutes(toks[i], r);
        }
        IERC20(USDC).approve(address(zap), type(uint256).max);
        out[0] = IERC20(USDC).balanceOf(address(this));

        // create with USDC: equal-ish weights
        BasketFactory.NewBasket memory p;
        p.name = "Base Dollar Basket";
        p.symbol = "BDB";
        p.thesis = "A probe basket: the most liquid Base stock tokens, bought with USDC, to prove the zap end to end.";
        p.tokens = toks;
        p.weightsBps = new uint16[](n);
        uint256 left = 10_000;
        for (uint256 i; i < n; ++i) {
            p.weightsBps[i] = uint16(i == n - 1 ? left : 10_000 / n);
            left -= p.weightsBps[i];
        }
        p.seedAmounts = new uint256[](n);
        uint16[] memory first = new uint16[](n);
        for (uint256 i; i < n; ++i) first[i] = 10_000;
        BasketVault v = BasketVault(zap.zapCreate(p, createUsd, first, 1));
        out[1] = uint256(uint160(address(v)));
        out[2] = v.balanceOf(address(this)); // creator shares from the USDC seed

        // buy more, then sell everything bought
        uint256[] memory split = new uint256[](n);
        uint256[] memory held = v.holdings();
        for (uint256 i; i < n; ++i) {
            (uint256 px,) = prices.priceOf(toks[i]);
            split[i] = held[i] * px / 10 ** IERC20Metadata(toks[i]).decimals(); // B20 tokens have 8 decimals
        }
        uint256 nav;
        for (uint256 i; i < n; ++i) nav += split[i];
        out[3] = nav * 1e18 / v.totalSupply(); // NAV per share, USD wad
        uint256 bought = zap.zapIn(address(v), buyUsd, split, first, 1, address(this));
        out[4] = bought;
        v.approve(address(zap), bought);
        out[5] = zap.zapOut(address(v), bought, first, 1, address(this));
        out[6] = IERC20(USDC).balanceOf(address(zap)); // must be 0
        out[7] = 1; // reached the end
    }
}
