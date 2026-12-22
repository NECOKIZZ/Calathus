// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IPriceAdapter} from "../interfaces/IPriceAdapter.sol";

interface IOutcomeVaultPrice {
    function priceChecked() external view returns (uint256 usdWad, bool ok);
}

/// @title OutcomePriceAdapter: prices outcome tokens at the best bid, everything else elsewhere.
/// @notice The spec marks a basket's outcome slice at the best bid (what it sells for now). After
/// settlement a token is worth its fixed payout. With no bid the price is not usable, so a basket
/// pauses what needs a price, the same rule as the existing price feed. Tokens not registered here
/// go to the fallback adapter, so one adapter serves a factory.
contract OutcomePriceAdapter is IPriceAdapter, Ownable {
    IPriceAdapter public fallbackAdapter;
    mapping(address => bool) public isOutcome;

    event FallbackSet(address adapter);
    event OutcomeSet(address indexed token, bool on);

    constructor(address owner_, IPriceAdapter fallback_) Ownable(owner_) {
        fallbackAdapter = fallback_;
        emit FallbackSet(address(fallback_));
    }

    function setFallback(IPriceAdapter fallback_) external onlyOwner {
        fallbackAdapter = fallback_;
        emit FallbackSet(address(fallback_));
    }

    function setOutcome(address token, bool on) external onlyOwner {
        isOutcome[token] = on;
        emit OutcomeSet(token, on);
    }

    function priceOf(address token) external view returns (uint256 usdWad, bool ok) {
        if (isOutcome[token]) {
            try IOutcomeVaultPrice(token).priceChecked() returns (uint256 p, bool good) {
                return (p, good);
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
