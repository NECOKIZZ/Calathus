// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {OutcomeVault} from "./OutcomeVault.sol";
import {IOutcomeReader} from "../interfaces/IOutcomeReader.sol";

/// @title OutcomeFactory: lists HIP-4 outcome sides as OutcomeVault clones.
/// @notice Listing is the owner's, because the settlement time is not readable on chain: it comes
/// from Hyperliquid's outcomeMeta and the vault stops buys 30 minutes before it. The factory checks
/// the hard limits it can: the outcome is trading, settlement is at most 14 days away and far
/// enough off for buys to run, and a new side starts under the per-side cap.
/// The owner can pause buys on a side; it can never stop sales, settlement or redeemSettled.
contract OutcomeFactory is Ownable {
    uint256 public constant MAX_TO_SETTLE = 14 days;
    uint256 public constant MIN_TO_SETTLE = 1 hours;
    uint256 public constant MAX_CAP_USD = 5_000e6; // $5,000 per side at first (spec)

    address public immutable implementation;
    address public immutable usdc;
    address public immutable coreWriter;
    address public immutable depositWallet;
    IOutcomeReader public immutable reader;
    address public treasury;

    mapping(uint32 => address) public vaultOf; // encoding (10 * outcome + side) -> vault
    address[] public vaults;

    event Listed(address indexed vault, uint32 indexed outcome, uint8 side, uint64 settleTime, uint256 capUsd);
    event TreasurySet(address treasury);

    error AlreadyListed(uint32 encoding);
    error BadSettleTime(uint64 settleTime);
    error BadCap(uint256 capUsd);
    error NotTrading(uint32 outcome);
    error Unknown(address vault);

    constructor(
        address owner_,
        address usdc_,
        address coreWriter_,
        address depositWallet_,
        IOutcomeReader reader_,
        address treasury_
    ) Ownable(owner_) {
        implementation = address(new OutcomeVault());
        usdc = usdc_;
        coreWriter = coreWriter_;
        depositWallet = depositWallet_;
        reader = reader_;
        treasury = treasury_;
    }

    function setTreasury(address t) external onlyOwner {
        treasury = t;
        emit TreasurySet(t);
    }

    function list(
        uint32 outcome,
        uint8 side,
        uint64 settleTime,
        uint256 capUsd,
        string calldata name_,
        string calldata symbol_
    ) external onlyOwner returns (address vault) {
        uint32 enc = outcome * 10 + side;
        if (side > 1) revert NotTrading(outcome);
        if (vaultOf[enc] != address(0)) revert AlreadyListed(enc);
        if (settleTime < block.timestamp + MIN_TO_SETTLE || settleTime > block.timestamp + MAX_TO_SETTLE) {
            revert BadSettleTime(settleTime);
        }
        if (capUsd == 0 || capUsd > MAX_CAP_USD) revert BadCap(capUsd);
        (uint8 status,) = reader.outcomeStatus(outcome);
        if (status != 1) revert NotTrading(outcome);
        vault = Clones.clone(implementation);
        OutcomeVault(vault).initialize(
            usdc, coreWriter, depositWallet, address(reader), treasury, outcome, side, settleTime, capUsd, name_, symbol_
        );
        vaultOf[enc] = vault;
        vaults.push(vault);
        emit Listed(vault, outcome, side, settleTime, capUsd);
    }

    function setBuysPaused(address vault, bool paused) external onlyOwner {
        if (OutcomeVault(vault).factory() != address(this)) revert Unknown(vault);
        OutcomeVault(vault).setBuysPaused(paused);
    }

    function vaultCount() external view returns (uint256) {
        return vaults.length;
    }

    function allVaults() external view returns (address[] memory) {
        return vaults;
    }
}
