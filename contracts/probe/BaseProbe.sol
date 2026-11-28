// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {BasketFactory} from "../BasketFactory.sol";
import {BasketVault} from "../BasketVault.sol";
import {ChainlinkPriceAdapter, IAggregatorV3} from "../ChainlinkPriceAdapter.sol";

/// @notice NOT deployed. Base's B20 stock tokens are native precompiles, so a local fork can't run them.
/// `scripts/base-probe.mjs` runs this as an eth_call against Base mainnet, with this code placed (state
/// override) at an address that already holds B20 stocks (Uniswap v4's PoolManager). Inside that one
/// read-only call it deploys the real ChainlinkPriceAdapter, BasketFactory and BasketVault, makes a basket
/// from real B20 tokens priced by their real Chainlink feeds, mints and redeems, and returns what happened.
/// Nothing is sent on-chain. Uses no storage of its own (the host's storage is not ours).
contract BaseProbe {
    function run() external returns (uint256[] memory out) {
        address[4] memory t = [
            0xb2000000000000000000002D0BA3164cc74f58B7, // GOOGLc
            0xb20000000000000000000078ee7ce2fE4908108C, // NVDAc
            0xb2000000000000000000008bC8786B856E61707C, // METAc
            0xb200000000000000000000C2e324d24d7eEcd1fb //  AAPLc
        ];
        address[4] memory f = [
            0x5bF49E0ffA937CE2FfF033c739aD7C634c4D34F2,
            0x04689a41629776563E6822F76f2e57D148d28513,
            0x6526aE6797A76123638b863AeE4dD27Ba4E4b27D,
            0x787f13dEa48Db0897CbCDD985de77809D837F988
        ];
        out = new uint256[](40);
        ChainlinkPriceAdapter prices = new ChainlinkPriceAdapter(address(this));
        BasketFactory factory = new BasketFactory(address(this), prices);
        BasketFactory.NewBasket memory p;
        p.name = "Base Big Four";
        p.symbol = "BB4";

        p.thesis = "A test thesis: these stocks belong together for reasons this test does not need to argue.";
        p.tokens = new address[](4);
        p.weightsBps = new uint16[](4);
        p.seedAmounts = new uint256[](4);
        for (uint256 i; i < 4; ++i) {
            prices.setFeed(t[i], IAggregatorV3(f[i]), 4 days, address(0), "");
            factory.setToken(t[i], BasketFactory.Kind.STOCK, true);
            (uint256 px, bool ok) = prices.priceOf(t[i]);
            out[i] = px; //                                   [0..3] Chainlink price, 18 dec
            out[4 + i] = ok ? 1 : 0; //                        [4..7] usable
            p.tokens[i] = t[i];
            p.weightsBps[i] = 2500;
            p.seedAmounts[i] = uint256(25e18) * 1e8 / px; //   $25 each, 8-decimal B20s
            out[8 + i] = p.seedAmounts[i]; //                  [8..11] seed
            IERC20(t[i]).approve(address(factory), type(uint256).max);
        }
        p.mode = BasketVault.Mode.RIDER;
        BasketVault v = BasketVault(factory.createBasket(p));
        out[12] = v.totalSupply(); //                          [12] shares after the $100 seed
        for (uint256 i; i < 4; ++i) {
            out[13 + i] = IERC20(t[i]).balanceOf(address(v)); // [13..16] real B20 balance in the vault
            IERC20(t[i]).approve(address(v), type(uint256).max);
        }
        uint256[] memory maxes = new uint256[](4);
        for (uint256 i; i < 4; ++i) maxes[i] = type(uint256).max;
        uint256[] memory paid = v.mint(2e18, address(this), maxes);
        uint256[] memory got = v.redeem(2e18, address(this), new uint256[](4));
        for (uint256 i; i < 4; ++i) {
            out[17 + i] = paid[i]; //                          [17..20] paid to mint 2 shares
            out[21 + i] = got[i]; //                           [21..24] got back redeeming them
            out[25 + i] = v.owed(address(this), t[i]); //      [25..28] set aside (should be 0)
            out[29 + i] = IERC20(t[i]).balanceOf(address(v)); // [29..32] vault balance after
            out[33 + i] = v.held(t[i]); //                     [33..36] recorded holdings
        }
        out[37] = v.totalSupply(); //                          [37] supply after
        out[38] = uint256(uint160(address(v)));
        out[39] = 1; //                                        [39] reached the end
    }
}
