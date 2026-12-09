// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @notice UTC daily signed-gas and reimbursement quotas.
interface IQuotaGuard {
    /// @notice Set the sole consumer once as owner.
    function setConsumer(address consumer_) external;
    /// @notice Check and consume all four quotas atomically; return UTC day.
    function consume(uint256 appId, address user, uint256 gasLimit, uint256 maxCost) external returns (uint256 day);
    /// @notice Refund unused spend to the original UTC day; over-refunds revert.
    function refundSpend(uint256 appId, uint256 day, uint256 amount) external;
    /// @notice Return app transactions, user transactions, signed gas and spend for a day.
    function usage(uint256 appId, address user, uint256 day) external view returns (uint256, uint256, uint256, uint256);
    /// @notice Return each remaining quota for the current UTC day, saturating at zero.
    function remaining(uint256 appId, address user) external view returns (uint256, uint256, uint256, uint256);
}
