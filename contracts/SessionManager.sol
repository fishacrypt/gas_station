// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {ISponsorRegistry} from "./interfaces/ISponsorRegistry.sol";
import {ISessionManager} from "./interfaces/ISessionManager.sol";

/// @notice EOA session authorizations; permissionsHash is exactly keccak256(abi.encode(targets, selectors)).
contract SessionManager is ISessionManager, Ownable2Step, EIP712 {
    error InvalidAddress();
    error AlreadyWired();
    error NotWired();
    error OnlyForwarder();
    error InvalidAuthorization();
    error InvalidPermissions();
    error ProtocolTarget();
    error SlotActive();
    error SaltUsed();
    error InvalidSignature();
    error InvalidSession();
    error SignatureExpired();

    event ForwarderSet(address indexed forwarder);
    event ProtocolContractSet(address indexed protocolContract);
    event SessionRegistered(address indexed user, address indexed sessionKey, uint256 indexed appId,
        bytes32 permissionsHash, uint64 expiry, uint32 maxCalls, uint256 salt);
    event SessionPermissionGranted(address indexed user, address indexed sessionKey, address indexed target, bytes4 selector);
    event SessionRevoked(address indexed user, address indexed sessionKey, uint256 revokeNonce);
    event SessionCallConsumed(address indexed user, address indexed sessionKey, uint256 indexed appId, uint32 used);

    /// @notice EIP-712 authorization type hash; array permissions are hashed separately.
    bytes32 public constant SESSION_AUTHORIZATION_TYPEHASH = keccak256(
        "SessionAuthorization(address user,address sessionKey,uint256 appId,bytes32 permissionsHash,uint64 expiry,uint32 maxCalls,uint256 salt)"
    );
    /// @notice EIP-712 revocation type hash.
    bytes32 public constant REVOKE_SESSION_TYPEHASH = keccak256(
        "RevokeSession(address user,address sessionKey,uint256 nonce,uint256 deadline)"
    );
    /// @notice Immutable application registry.
    ISponsorRegistry public immutable registry;
    /// @notice Sole forwarder, assigned once.
    address public forwarder;
    /// @notice Whether registry/vault/quota wiring has been fixed.
    bool public protocolContractsSet;
    /// @notice Immutable-after-wiring protocol denylist.
    mapping(address => bool) public isProtocolContract;
    /// @notice Permanent per-user salt replay protection.
    mapping(address => mapping(uint256 => bool)) public usedSalts;
    /// @notice Sequential per-user signed revocation nonce.
    mapping(address => uint256) public revokeNonces;
    mapping(address => mapping(address => Session)) private _sessions;
    mapping(address => mapping(address => uint256)) private _generation;
    mapping(address => mapping(address => mapping(bytes32 => uint256))) private _permissionGeneration;

    constructor(ISponsorRegistry registry_, address owner_)
        Ownable(owner_) EIP712("QMSSessionManager", "1")
    {
        if (address(registry_) == address(0)) revert InvalidAddress();
        registry = registry_;
        isProtocolContract[address(this)] = true;
        isProtocolContract[address(registry_)] = true;
        emit ProtocolContractSet(address(this));
        emit ProtocolContractSet(address(registry_));
    }

    /// @inheritdoc ISessionManager
    function setForwarder(address forwarder_) external override onlyOwner {
        if (forwarder != address(0)) revert AlreadyWired();
        if (forwarder_ == address(0) || forwarder_.code.length == 0 || isProtocolContract[forwarder_]) {
            revert InvalidAddress();
        }
        forwarder = forwarder_;
        isProtocolContract[forwarder_] = true;
        emit ForwarderSet(forwarder_);
        emit ProtocolContractSet(forwarder_);
    }

    /// @inheritdoc ISessionManager
    function setProtocolContracts(address[] calldata contracts_) external override onlyOwner {
        if (protocolContractsSet) revert AlreadyWired();
        if (contracts_.length != 3 || contracts_[0] != address(registry)) revert InvalidPermissions();
        for (uint256 i; i < 3; ++i) {
            address target = contracts_[i];
            if (target == address(0) || target.code.length == 0 || target == address(this) || target == forwarder) {
                revert InvalidAddress();
            }
            for (uint256 j; j < i; ++j) if (contracts_[j] == target) revert InvalidAddress();
            isProtocolContract[target] = true;
            emit ProtocolContractSet(target);
        }
        protocolContractsSet = true;
    }

    /// @inheritdoc ISessionManager
    function registerSession(SessionAuthorization calldata auth, address[] calldata targets,
        bytes4[] calldata selectors, bytes calldata userSignature) external override
    {
        if (!protocolContractsSet || forwarder == address(0)) revert NotWired();
        if (auth.user == address(0) || auth.sessionKey == address(0) || auth.sessionKey == auth.user
            || auth.expiry <= block.timestamp || auth.maxCalls == 0) revert InvalidAuthorization();
        if (targets.length == 0 || targets.length > 32 || targets.length != selectors.length
            || keccak256(abi.encode(targets, selectors)) != auth.permissionsHash) revert InvalidPermissions();
        _verifyRegistration(auth, userSignature);
        _storeSession(auth, targets, selectors);
        _emitRegistered(auth);
    }

    function _emitRegistered(SessionAuthorization calldata auth) private {
        emit SessionRegistered(auth.user, auth.sessionKey, auth.appId, auth.permissionsHash,
            auth.expiry, auth.maxCalls, auth.salt);
    }

    function _verifyRegistration(SessionAuthorization calldata auth, bytes calldata userSignature) private view {
        Session storage prior = _sessions[auth.user][auth.sessionKey];
        // Even an exhausted slot remains active until expiry or explicit revocation.
        if (prior.expiry > block.timestamp && !prior.revoked) revert SlotActive();
        if (usedSalts[auth.user][auth.salt]) revert SaltUsed();
        registry.sponsorOf(auth.appId);
        bytes32 structHash = keccak256(abi.encode(SESSION_AUTHORIZATION_TYPEHASH, auth.user, auth.sessionKey,
            auth.appId, auth.permissionsHash, auth.expiry, auth.maxCalls, auth.salt));
        if (ECDSA.recover(_hashTypedDataV4(structHash), userSignature) != auth.user) revert InvalidSignature();
    }

    function _storeSession(SessionAuthorization calldata auth, address[] calldata targets, bytes4[] calldata selectors)
        private
    {
        usedSalts[auth.user][auth.salt] = true;
        uint256 generation = ++_generation[auth.user][auth.sessionKey];
        _sessions[auth.user][auth.sessionKey] = Session(auth.appId, auth.expiry, auth.maxCalls, 0, false);
        for (uint256 i; i < targets.length; ++i) {
            if (targets[i] == address(0) || isProtocolContract[targets[i]]) revert ProtocolTarget();
            // Generation tagging prevents permissions from a previous slot registration leaking into this one.
            _permissionGeneration[auth.user][auth.sessionKey][_callHash(targets[i], selectors[i])] = generation;
            emit SessionPermissionGranted(auth.user, auth.sessionKey, targets[i], selectors[i]);
        }
    }

    /// @inheritdoc ISessionManager
    function revokeSession(address sessionKey) external override { _revoke(msg.sender, sessionKey); }

    /// @inheritdoc ISessionManager
    function revokeSessionWithSig(address user, address sessionKey, uint256 deadline, bytes calldata signature)
        external override
    {
        if (block.timestamp > deadline) revert SignatureExpired();
        bytes32 structHash = keccak256(abi.encode(REVOKE_SESSION_TYPEHASH, user, sessionKey, revokeNonces[user], deadline));
        if (user == address(0) || ECDSA.recover(_hashTypedDataV4(structHash), signature) != user) revert InvalidSignature();
        _revoke(user, sessionKey);
    }

    /// @inheritdoc ISessionManager
    function consumeCall(address user, address sessionKey, uint256 appId, address target, bytes4 selector, uint256 value)
        external override
    {
        if (msg.sender != forwarder) revert OnlyForwarder();
        if (!isCallAllowedForSession(user, sessionKey, appId, target, selector, value)) revert InvalidSession();
        uint32 used = ++_sessions[user][sessionKey].used;
        emit SessionCallConsumed(user, sessionKey, appId, used);
    }

    /// @inheritdoc ISessionManager
    function getSession(address user, address sessionKey) external view override returns (Session memory) {
        return _sessions[user][sessionKey];
    }

    /// @inheritdoc ISessionManager
    function isSessionValid(address user, address sessionKey) public view override returns (bool) {
        Session storage session = _sessions[user][sessionKey];
        return session.maxCalls != 0 && !session.revoked && block.timestamp < session.expiry && session.used < session.maxCalls;
    }

    /// @inheritdoc ISessionManager
    function isCallAllowedForSession(address user, address sessionKey, uint256 appId, address target, bytes4 selector, uint256 value)
        public view override returns (bool)
    {
        return value == 0 && !isProtocolContract[target] && target != address(0)
            && isSessionValid(user, sessionKey) && _sessions[user][sessionKey].appId == appId
            && allowedCall(user, sessionKey, _callHash(target, selector));
    }

    /// @inheritdoc ISessionManager
    function allowedCall(address user, address sessionKey, bytes32 callHash) public view override returns (bool) {
        uint256 generation = _generation[user][sessionKey];
        return generation != 0 && _permissionGeneration[user][sessionKey][callHash] == generation;
    }

    /// @notice Return the EIP-712 domain separator for the current chain.
    function DOMAIN_SEPARATOR() external view returns (bytes32) { return _domainSeparatorV4(); }

    function _revoke(address user, address sessionKey) private {
        Session storage session = _sessions[user][sessionKey];
        if (session.maxCalls == 0) revert InvalidSession();
        session.revoked = true;
        uint256 nonce = revokeNonces[user]++;
        emit SessionRevoked(user, sessionKey, nonce);
    }

    function _callHash(address target, bytes4 selector) private pure returns (bytes32) {
        return keccak256(abi.encode(target, selector));
    }
}
