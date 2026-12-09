// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @notice EIP-712 user-authorized, bounded session keys.
interface ISessionManager {
    struct SessionAuthorization {
        address user;
        address sessionKey;
        uint256 appId;
        bytes32 permissionsHash;
        uint64 expiry;
        uint32 maxCalls;
        uint256 salt;
    }
    struct Session {
        uint256 appId;
        uint64 expiry;
        uint32 maxCalls;
        uint32 used;
        bool revoked;
    }
    /// @notice Set the sole forwarder once as owner.
    function setForwarder(address forwarder_) external;
    /// @notice Set exactly registry, vault and quota guard once as owner, in that order.
    function setProtocolContracts(address[] calldata contracts_) external;
    /// @notice Register an authorization signed by its user; at most 32 parallel permission entries.
    function registerSession(SessionAuthorization calldata auth, address[] calldata targets, bytes4[] calldata selectors, bytes calldata userSignature) external;
    /// @notice Revoke the caller's session key.
    function revokeSession(address sessionKey) external;
    /// @notice Submit a user's signed revocation using its current revoke nonce.
    function revokeSessionWithSig(address user, address sessionKey, uint256 deadline, bytes calldata signature) external;
    /// @notice Consume a permitted zero-value session call as the forwarder.
    function consumeCall(address user, address sessionKey, uint256 appId, address target, bytes4 selector, uint256 value) external;
    /// @notice Return stored session data.
    function getSession(address user, address sessionKey) external view returns (Session memory);
    /// @notice Return whether a session is registered, unrevoked, unexpired and not exhausted.
    function isSessionValid(address user, address sessionKey) external view returns (bool);
    /// @notice Check all session call restrictions without consuming a call.
    function isCallAllowedForSession(address user, address sessionKey, uint256 appId, address target, bytes4 selector, uint256 value) external view returns (bool);
    /// @notice Return the current generation's permission for a pair, independent of session expiry.
    function allowedCall(address user, address sessionKey, bytes32 callHash) external view returns (bool);
}
