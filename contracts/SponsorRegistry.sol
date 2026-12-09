// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ISponsorRegistry} from "./interfaces/ISponsorRegistry.sol";

/// @notice Sponsor-controlled native-QMS application policies and allowlists.
contract SponsorRegistry is ISponsorRegistry, Ownable2Step {
    error UnknownApp(uint256 appId);
    error NotSponsor();
    error NotPendingSponsor();
    error InvalidAddress();
    error InvalidPolicy();
    error InvalidBatch();

    event AppRegistered(uint256 indexed appId, address indexed sponsor, string name, Policy policy);
    event ActivationChanged(uint256 indexed appId, bool active);
    event PolicyChanged(uint256 indexed appId, Policy policy);
    event TargetChanged(uint256 indexed appId, address indexed target, bool allowed);
    event SelectorChanged(uint256 indexed appId, address indexed target, bytes4 indexed selector, bool allowed);
    event RelayerChanged(uint256 indexed appId, address indexed relayer, bool allowed);
    event SponsorProposed(uint256 indexed appId, address indexed sponsor, address indexed pendingSponsor);
    event SponsorTransferred(uint256 indexed appId, address indexed previousSponsor, address indexed newSponsor);

    uint256 private _appCount;
    mapping(uint256 => App) private _apps;
    mapping(uint256 => mapping(address => bool)) private _targets;
    mapping(uint256 => mapping(address => mapping(bytes4 => bool))) private _selectors;
    mapping(uint256 => mapping(address => bool)) private _relayers;

    constructor(address owner_) Ownable(owner_) {}

    modifier onlySponsor(uint256 appId) {
        if (_app(appId).sponsor != msg.sender) revert NotSponsor();
        _;
    }

    /// @inheritdoc ISponsorRegistry
    function registerApp(string calldata name, address sponsor_, Policy calldata initial)
        external override returns (uint256 appId)
    {
        if (sponsor_ != msg.sender) revert NotSponsor();
        _validatePolicy(initial);
        appId = ++_appCount;
        _apps[appId] = App(msg.sender, address(0), false, initial, name);
        emit AppRegistered(appId, msg.sender, name, initial);
    }

    /// @inheritdoc ISponsorRegistry
    function setActive(uint256 appId, bool active) external override onlySponsor(appId) {
        _apps[appId].active = active;
        emit ActivationChanged(appId, active);
    }

    /// @inheritdoc ISponsorRegistry
    function setPolicy(uint256 appId, Policy calldata policy) external override onlySponsor(appId) {
        _validatePolicy(policy);
        _apps[appId].policy = policy;
        emit PolicyChanged(appId, policy);
    }

    /// @inheritdoc ISponsorRegistry
    function proposeSponsor(uint256 appId, address newSponsor) external override onlySponsor(appId) {
        if (newSponsor == address(0)) revert InvalidAddress();
        _apps[appId].pendingSponsor = newSponsor;
        emit SponsorProposed(appId, msg.sender, newSponsor);
    }

    /// @inheritdoc ISponsorRegistry
    function acceptSponsor(uint256 appId) external override {
        App storage app = _app(appId);
        if (app.pendingSponsor != msg.sender) revert NotPendingSponsor();
        address previous = app.sponsor;
        app.sponsor = msg.sender;
        app.pendingSponsor = address(0);
        emit SponsorTransferred(appId, previous, msg.sender);
    }

    /// @inheritdoc ISponsorRegistry
    function setTarget(uint256 appId, address target, bool allowed) external override onlySponsor(appId) {
        _setTarget(appId, target, allowed);
    }

    /// @inheritdoc ISponsorRegistry
    function setTargets(uint256 appId, address[] calldata targets, bool allowed) external override onlySponsor(appId) {
        if (targets.length == 0 || targets.length > 256) revert InvalidBatch();
        for (uint256 i; i < targets.length; ++i) _setTarget(appId, targets[i], allowed);
    }

    /// @inheritdoc ISponsorRegistry
    function setSelector(uint256 appId, address target, bytes4 selector, bool allowed)
        external override onlySponsor(appId)
    {
        _validateTarget(target);
        _selectors[appId][target][selector] = allowed;
        emit SelectorChanged(appId, target, selector, allowed);
    }

    /// @inheritdoc ISponsorRegistry
    function setSelectors(uint256 appId, address target, bytes4[] calldata selectors, bool allowed)
        external override onlySponsor(appId)
    {
        _validateTarget(target);
        if (selectors.length == 0 || selectors.length > 256) revert InvalidBatch();
        for (uint256 i; i < selectors.length; ++i) {
            _selectors[appId][target][selectors[i]] = allowed;
            emit SelectorChanged(appId, target, selectors[i], allowed);
        }
    }

    /// @inheritdoc ISponsorRegistry
    function setRelayer(uint256 appId, address relayer, bool allowed) external override onlySponsor(appId) {
        if (relayer == address(0)) revert InvalidAddress();
        _relayers[appId][relayer] = allowed;
        emit RelayerChanged(appId, relayer, allowed);
    }

    /// @inheritdoc ISponsorRegistry
    function sponsorOf(uint256 appId) external view override returns (address) { return _app(appId).sponsor; }
    /// @inheritdoc ISponsorRegistry
    function getApp(uint256 appId) external view override returns (App memory) { return _app(appId); }
    /// @inheritdoc ISponsorRegistry
    function getPolicy(uint256 appId) external view override returns (Policy memory) { return _app(appId).policy; }
    /// @inheritdoc ISponsorRegistry
    function isActive(uint256 appId) external view override returns (bool) {
        App storage app = _apps[appId];
        return app.sponsor != address(0) && app.active && (app.policy.expiry == 0 || block.timestamp < app.policy.expiry);
    }
    /// @inheritdoc ISponsorRegistry
    function isTargetAllowed(uint256 appId, address target) external view override returns (bool) {
        return _targets[appId][target];
    }
    /// @inheritdoc ISponsorRegistry
    function isCallAllowed(uint256 appId, address target, bytes4 selector) external view override returns (bool) {
        // The forwarder separately rejects calldata shorter than four bytes; bytes4(0) can be a real selector.
        return _targets[appId][target] && _selectors[appId][target][selector];
    }
    /// @inheritdoc ISponsorRegistry
    function isRelayer(uint256 appId, address relayer) external view override returns (bool) {
        return _relayers[appId][relayer];
    }
    /// @inheritdoc ISponsorRegistry
    function appCount() external view override returns (uint256) { return _appCount; }

    function _app(uint256 appId) private view returns (App storage app) {
        app = _apps[appId];
        if (app.sponsor == address(0)) revert UnknownApp(appId);
    }

    function _validatePolicy(Policy calldata policy) private pure {
        if (policy.maxGasPerTx == 0 || policy.maxFeePerGas == 0 || policy.dailyTxQuota == 0
            || policy.perUserDailyTxQuota > policy.dailyTxQuota || policy.maxGasPerTx > policy.dailyGasQuota) {
            revert InvalidPolicy();
        }
    }

    function _validateTarget(address target) private view {
        if (target == address(0) || target == address(this)) revert InvalidAddress();
    }

    function _setTarget(uint256 appId, address target, bool allowed) private {
        _validateTarget(target);
        _targets[appId][target] = allowed;
        emit TargetChanged(appId, target, allowed);
    }
}
