// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @notice Native-QMS escrow and relayer pull payments.
interface ISponsorVault {
    /// @notice Set the sole forwarder once as owner.
    function setForwarder(address forwarder_) external;
    /// @notice Fund an existing app with native QMS.
    function depositFor(uint256 appId) external payable;
    /// @notice Reserve available application funds as forwarder.
    function reserve(uint256 appId, uint256 amount) external;
    /// @notice Release reserved application funds as forwarder.
    function release(uint256 appId, uint256 amount) external;
    /// @notice Convert a reservation to relayer credits and release the remainder.
    function settle(uint256 appId, address relayer, uint256 reservedAmount, uint256 actualCost) external;
    /// @notice Withdraw only unreserved funds as the current sponsor.
    function withdraw(uint256 appId, uint256 amount, address payable to) external;
    /// @notice Claim the caller's entire native-QMS credit.
    function claimCredits(address payable to) external;
    /// @notice Return application funds including reservations.
    function balanceOf(uint256 appId) external view returns (uint256);
    /// @notice Return application reservations.
    function reservedOf(uint256 appId) external view returns (uint256);
    /// @notice Return unreserved application funds.
    function availableOf(uint256 appId) external view returns (uint256);
    /// @notice Return unreserved application funds (alias).
    function availableBalance(uint256 appId) external view returns (uint256);
    /// @notice Return relayer claimable credit.
    function creditsOf(address relayer) external view returns (uint256);
}
