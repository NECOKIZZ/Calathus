// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IPriceAdapter} from "./interfaces/IPriceAdapter.sol";

interface IInverseTokenNav {
    function navPerShareChecked() external view returns (uint256 usdWad, bool ok);
}

/// @title InversePriceAdapter: prices i tokens at their own NAV, everything else through another adapter.
/// @notice An i token's price is its NAV per share, read live from the token (its HyperEVM cash plus its
/// HyperCore account, the way Bounce's exchangeRate and LiquidV's convertToAssets work). The read
/// counts as usable only when the token says it is: seeded, a fresh Core read, and no money move or
/// bridge in flight. Stocks and every token not registered here go to the fallback adapter
/// (HyperCorePriceAdapter on HyperEVM, Chainlink elsewhere), so a factory can use this one adapter.
contract InversePriceAdapter is IPriceAdapter, Ownable {
    IPriceAdapter public fallbackAdapter;
    mapping(address => bool) public isInverse;

    event FallbackSet(address adapter);
    event InverseSet(address indexed token, bool on);

    constructor(address owner_, IPriceAdapter fallback_) Ownable(owner_) {
        fallbackAdapter = fallback_;
        emit FallbackSet(address(fallback_));
    }

    function setFallback(IPriceAdapter fallback_) external onlyOwner {
        fallbackAdapter = fallback_;
        emit FallbackSet(address(fallback_));
    }

    function setInverse(address token, bool on) external onlyOwner {
        isInverse[token] = on;
        emit InverseSet(token, on);
    }

    /// @inheritdoc IPriceAdapter
    function priceOf(address token) external view returns (uint256 usdWad, bool ok) {
        if (isInverse[token]) {
            try IInverseTokenNav(token).navPerShareChecked() returns (uint256 p, bool good) {
                return (p, good && p != 0);
            } catch {
                return (0, false);
            }
        }
        IPriceAdapter f = fallbackAdapter;
        if (address(f) == address(0)) return (0, false);
        try f.priceOf(token) returns (uint256 p, bool good) {
            return (p, good);
        } catch {
            return (0, false);
        }
    }
}
