// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ISponsorRegistry} from "./interfaces/ISponsorRegistry.sol";
import {IQuotaGuard} from "./interfaces/IQuotaGuard.sol";

/// @notice UTC buckets charge signed gas units and reserve worst-case native-QMS spend.
contract QuotaGuard is IQuotaGuard, Ownable2Step {
    error InvalidAddress();
    error AlreadyWired();
    error OnlyConsumer();
    error AppTxQuotaExceeded();
    error UserTxQuotaExceeded();
    error AppGasQuotaExceeded();
    error AppSpendQuotaExceeded();
    error InvalidRefund();

    event ConsumerSet(address indexed consumer);
    event QuotaConsumed(uint256 indexed appId, address indexed user, uint256 indexed day, uint256 gasLimit, uint256 maxCost);
    event SpendRefunded(uint256 indexed appId, uint256 indexed day, uint256 amount);

    /// @notice Immutable policy registry.
    ISponsorRegistry public immutable registry;
    /// @notice Sole consumer, assigned once.
    address public consumer;
    mapping(uint256 => mapping(uint256 => uint256)) private _appTx;
    mapping(uint256 => mapping(address => mapping(uint256 => uint256))) private _userTx;
    mapping(uint256 => mapping(uint256 => uint256)) private _appGas;
    mapping(uint256 => mapping(uint256 => uint256)) private _appSpend;

    constructor(ISponsorRegistry registry_, address owner_) Ownable(owner_) {
        if (address(registry_) == address(0)) revert InvalidAddress();
        registry = registry_;
    }

    modifier onlyConsumer() {
        if (msg.sender != consumer) revert OnlyConsumer();
        _;
    }

    /// @inheritdoc IQuotaGuard
    function setConsumer(address consumer_) external override onlyOwner {
        if (consumer != address(0)) revert AlreadyWired();
        if (consumer_ == address(0) || consumer_.code.length == 0) revert InvalidAddress();
        consumer = consumer_;
        emit ConsumerSet(consumer_);
    }

    /// @inheritdoc IQuotaGuard
    function consume(uint256 appId, address user, uint256 gasLimit, uint256 maxCost)
        external override onlyConsumer returns (uint256 day)
    {
        day = block.timestamp / 1 days;
        ISponsorRegistry.Policy memory p = registry.getPolicy(appId);
        if (_appTx[appId][day] >= p.dailyTxQuota) revert AppTxQuotaExceeded();
        if (_userTx[appId][user][day] >= p.perUserDailyTxQuota) revert UserTxQuotaExceeded();
        if (_appGas[appId][day] > p.dailyGasQuota || gasLimit > p.dailyGasQuota - _appGas[appId][day]) {
            revert AppGasQuotaExceeded();
        }
        if (_appSpend[appId][day] > p.dailyReimbursementCap
            || maxCost > p.dailyReimbursementCap - _appSpend[appId][day]) revert AppSpendQuotaExceeded();
        ++_appTx[appId][day];
        ++_userTx[appId][user][day];
        _appGas[appId][day] += gasLimit;
        _appSpend[appId][day] += maxCost;
        emit QuotaConsumed(appId, user, day, gasLimit, maxCost);
    }

    /// @inheritdoc IQuotaGuard
    function refundSpend(uint256 appId, uint256 day, uint256 amount) external override onlyConsumer {
        if (amount > _appSpend[appId][day]) revert InvalidRefund();
        _appSpend[appId][day] -= amount;
        emit SpendRefunded(appId, day, amount);
    }

    /// @inheritdoc IQuotaGuard
    function usage(uint256 appId, address user, uint256 day)
        external view override returns (uint256, uint256, uint256, uint256)
    {
        return (_appTx[appId][day], _userTx[appId][user][day], _appGas[appId][day], _appSpend[appId][day]);
    }

    /// @inheritdoc IQuotaGuard
    function remaining(uint256 appId, address user) external view override returns (uint256, uint256, uint256, uint256) {
        uint256 day = block.timestamp / 1 days;
        ISponsorRegistry.Policy memory p = registry.getPolicy(appId);
        return (_left(p.dailyTxQuota, _appTx[appId][day]), _left(p.perUserDailyTxQuota, _userTx[appId][user][day]),
            _left(p.dailyGasQuota, _appGas[appId][day]), _left(p.dailyReimbursementCap, _appSpend[appId][day]));
    }

    function _left(uint256 limit, uint256 used) private pure returns (uint256) { return used < limit ? limit - used : 0; }
}
