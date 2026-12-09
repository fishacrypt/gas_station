// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {ISponsorRegistry} from "./interfaces/ISponsorRegistry.sol";
import {ISponsorVault} from "./interfaces/ISponsorVault.sol";

/// @notice Native QMS escrow. Forced native transfers can create an unaccounted surplus;
/// absent such EVM-forced transfers, native balance equals app balances plus credits.
contract SponsorVault is ISponsorVault, Ownable2Step, ReentrancyGuard {
    error InvalidAddress();
    error AlreadyWired();
    error OnlyForwarder();
    error NotSponsor();
    error InsufficientFunds();
    error InvalidReservation();
    error NativeTransferFailed();
    error DirectDepositDisabled();

    event ForwarderSet(address indexed forwarder);
    event Deposited(uint256 indexed appId, address indexed sender, uint256 amount);
    event Reserved(uint256 indexed appId, uint256 amount);
    event Released(uint256 indexed appId, uint256 amount);
    event Settled(uint256 indexed appId, address indexed relayer, uint256 reservedAmount, uint256 actualCost);
    event Withdrawn(uint256 indexed appId, address indexed sponsor, address indexed to, uint256 amount);
    event CreditsClaimed(address indexed relayer, address indexed to, uint256 amount);

    /// @notice Immutable application registry.
    ISponsorRegistry public immutable registry;
    /// @notice Sole forwarder, assigned once.
    address public forwarder;
    mapping(uint256 => uint256) private _balances;
    mapping(uint256 => uint256) private _reserved;
    mapping(address => uint256) private _credits;

    constructor(ISponsorRegistry registry_, address owner_) Ownable(owner_) {
        if (address(registry_) == address(0)) revert InvalidAddress();
        registry = registry_;
    }

    modifier onlyForwarder() {
        if (msg.sender != forwarder) revert OnlyForwarder();
        _;
    }

    /// @notice Reject unassigned native-QMS deposits; use depositFor.
    receive() external payable { revert DirectDepositDisabled(); }

    /// @inheritdoc ISponsorVault
    function setForwarder(address forwarder_) external override onlyOwner {
        if (forwarder != address(0)) revert AlreadyWired();
        if (forwarder_ == address(0) || forwarder_.code.length == 0) revert InvalidAddress();
        forwarder = forwarder_;
        emit ForwarderSet(forwarder_);
    }

    /// @inheritdoc ISponsorVault
    function depositFor(uint256 appId) external payable override {
        registry.sponsorOf(appId);
        _balances[appId] += msg.value;
        emit Deposited(appId, msg.sender, msg.value);
    }

    /// @inheritdoc ISponsorVault
    function reserve(uint256 appId, uint256 amount) external override onlyForwarder {
        if (amount > availableOf(appId)) revert InsufficientFunds();
        _reserved[appId] += amount;
        emit Reserved(appId, amount);
    }

    /// @inheritdoc ISponsorVault
    function release(uint256 appId, uint256 amount) external override onlyForwarder {
        if (amount > _reserved[appId]) revert InvalidReservation();
        _reserved[appId] -= amount;
        emit Released(appId, amount);
    }

    /// @inheritdoc ISponsorVault
    function settle(uint256 appId, address relayer, uint256 reservedAmount, uint256 actualCost)
        external override onlyForwarder
    {
        if (relayer == address(0)) revert InvalidAddress();
        if (actualCost > reservedAmount || reservedAmount > _reserved[appId]) revert InvalidReservation();
        _reserved[appId] -= reservedAmount;
        _balances[appId] -= actualCost;
        _credits[relayer] += actualCost;
        emit Settled(appId, relayer, reservedAmount, actualCost);
    }

    /// @inheritdoc ISponsorVault
    function withdraw(uint256 appId, uint256 amount, address payable to) external override nonReentrant {
        if (registry.sponsorOf(appId) != msg.sender) revert NotSponsor();
        if (to == address(0)) revert InvalidAddress();
        if (amount > availableOf(appId)) revert InsufficientFunds();
        _balances[appId] -= amount;
        emit Withdrawn(appId, msg.sender, to, amount);
        (bool sent,) = to.call{value: amount}("");
        if (!sent) revert NativeTransferFailed();
    }

    /// @inheritdoc ISponsorVault
    function claimCredits(address payable to) external override nonReentrant {
        if (to == address(0)) revert InvalidAddress();
        uint256 amount = _credits[msg.sender];
        _credits[msg.sender] = 0;
        emit CreditsClaimed(msg.sender, to, amount);
        (bool sent,) = to.call{value: amount}("");
        if (!sent) revert NativeTransferFailed();
    }

    /// @inheritdoc ISponsorVault
    function balanceOf(uint256 appId) external view override returns (uint256) { return _balances[appId]; }
    /// @inheritdoc ISponsorVault
    function reservedOf(uint256 appId) external view override returns (uint256) { return _reserved[appId]; }
    /// @inheritdoc ISponsorVault
    function availableOf(uint256 appId) public view override returns (uint256) { return _balances[appId] - _reserved[appId]; }
    /// @inheritdoc ISponsorVault
    function availableBalance(uint256 appId) external view override returns (uint256) { return availableOf(appId); }
    /// @inheritdoc ISponsorVault
    function creditsOf(address relayer) external view override returns (uint256) { return _credits[relayer]; }
}
