// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @notice Sponsor-owned application configuration; native QMS amounts are in wei.
interface ISponsorRegistry {
    struct Policy {
        uint128 dailyTxQuota;
        uint128 perUserDailyTxQuota;
        uint128 dailyGasQuota;
        uint128 dailyReimbursementCap;
        uint64 maxGasPerTx;
        uint128 maxFeePerGas;
        uint64 expiry;
    }
    struct App {
        address sponsor;
        address pendingSponsor;
        bool active;
        Policy policy;
        string name;
    }
    /// @notice Register an inactive application; sponsor_ must equal msg.sender.
    function registerApp(string calldata name, address sponsor_, Policy calldata initial) external returns (uint256);
    /// @notice Set application activation as its sponsor.
    function setActive(uint256 appId, bool active) external;
    /// @notice Replace application policy as its sponsor.
    function setPolicy(uint256 appId, Policy calldata policy) external;
    /// @notice Propose a nonzero successor sponsor.
    function proposeSponsor(uint256 appId, address newSponsor) external;
    /// @notice Accept the pending sponsorship.
    function acceptSponsor(uint256 appId) external;
    /// @notice Set a target's allowance.
    function setTarget(uint256 appId, address target, bool allowed) external;
    /// @notice Set up to 256 target allowances.
    function setTargets(uint256 appId, address[] calldata targets, bool allowed) external;
    /// @notice Set a selector allowance for a target.
    function setSelector(uint256 appId, address target, bytes4 selector, bool allowed) external;
    /// @notice Set up to 256 selector allowances for a target.
    function setSelectors(uint256 appId, address target, bytes4[] calldata selectors, bool allowed) external;
    /// @notice Set a relayer's allowance.
    function setRelayer(uint256 appId, address relayer, bool allowed) external;
    /// @notice Return the sponsor; revert for nonexistent applications.
    function sponsorOf(uint256 appId) external view returns (address);
    /// @notice Return the complete application.
    function getApp(uint256 appId) external view returns (App memory);
    /// @notice Return the application policy.
    function getPolicy(uint256 appId) external view returns (Policy memory);
    /// @notice Return activation including expiry; false for nonexistent applications.
    function isActive(uint256 appId) external view returns (bool);
    /// @notice Return the target allowance.
    function isTargetAllowed(uint256 appId, address target) external view returns (bool);
    /// @notice Return the conjunction of target and selector allowances.
    function isCallAllowed(uint256 appId, address target, bytes4 selector) external view returns (bool);
    /// @notice Return the relayer allowance.
    function isRelayer(uint256 appId, address relayer) external view returns (bool);
    /// @notice Return the number of registered applications.
    function appCount() external view returns (uint256);
}
