// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {ISponsorRegistry} from "./interfaces/ISponsorRegistry.sol";
import {ISponsorVault} from "./interfaces/ISponsorVault.sol";
import {IQuotaGuard} from "./interfaces/IQuotaGuard.sol";
import {ISessionManager} from "./interfaces/ISessionManager.sol";

/// @notice Native-QMS sponsored ERC-2771 execution. No token or USDC accounting.
/// @dev Reimbursement is an on-chain upper-bounded estimate (gasleft delta plus fixed overhead),
/// not an exact transaction receipt cost; reconcile it off-chain against transaction receipts.
contract QMSForwarder is Ownable2Step, Pausable, ReentrancyGuard, EIP712 {
    struct ForwardRequest {
        uint256 appId;
        address from;
        address to;
        uint256 value;
        uint256 gas;
        uint256 maxFeePerGas;
        uint256 nonce;
        uint48 deadline;
        bytes data;
    }

    error InvalidAddress();
    error InactiveApp();
    error UnauthorizedRelayer();
    error RequestExpired();
    error InvalidFee();
    error InvalidGasLimit();
    error ValueMismatch();
    error CallNotAllowed();
    error InvalidNonce();
    error InvalidSigner();
    error InsufficientGas();
    error RenounceDisabled();

    event ExecutedRequest(uint256 indexed appId, address indexed from, address indexed to,
        uint256 nonce, bool success, uint256 gasUsed, uint256 actualCost, address relayer);

    /// @notice Constant estimate for intrinsic gas, calldata, signature recovery and quota/vault bookkeeping.
    /// @dev Measured on a local fork of the protocol: a warm execute() costs ~170k gas beyond a trivial recipient
    /// call and the first request of a UTC day (cold quota slots) ~290k. Not user-controlled and not a guarantee
    /// of full relayer reimbursement; reconcile against receipts off-chain.
    uint256 public constant GAS_OVERHEAD = 200_000;
    /// @notice Buffer for CALL costs and instructions preceding CALL.
    uint256 public constant CALL_GAS_BUFFER = 40_000;
    /// @notice Exact ordered EIP-712 ForwardRequest type hash.
    bytes32 public constant FORWARD_REQUEST_TYPEHASH = keccak256(
        "ForwardRequest(uint256 appId,address from,address to,uint256 value,uint256 gas,uint256 maxFeePerGas,uint256 nonce,uint48 deadline,bytes data)"
    );
    /// @notice Immutable application registry.
    ISponsorRegistry public immutable registry;
    /// @notice Immutable native-QMS vault.
    ISponsorVault public immutable vault;
    /// @notice Immutable daily quota guard.
    IQuotaGuard public immutable quotaGuard;
    /// @notice Immutable session manager.
    ISessionManager public immutable sessionManager;
    /// @notice Sequential nonces shared by direct and session signatures for each user.
    mapping(address => uint256) public nonces;

    constructor(ISponsorRegistry registry_, ISponsorVault vault_, IQuotaGuard quotaGuard_,
        ISessionManager sessionManager_, address owner_) Ownable(owner_) EIP712("QMSForwarder", "1")
    {
        if (address(registry_) == address(0) || address(vault_) == address(0)
            || address(quotaGuard_) == address(0) || address(sessionManager_) == address(0)) revert InvalidAddress();
        registry = registry_;
        vault = vault_;
        quotaGuard = quotaGuard_;
        sessionManager = sessionManager_;
    }

    /// @notice Renouncing is disabled: a paused forwarder with no owner could never be unpaused.
    function renounceOwnership() public pure override { revert RenounceDisabled(); }

    /// @notice Pause execution globally as owner; read-only preflight then returns false.
    function pause() external onlyOwner { _pause(); }
    /// @notice Resume execution globally as owner.
    function unpause() external onlyOwner { _unpause(); }

    /// @notice Execute a zero-value user/session signature as an allowed relayer and accrue reimbursement credits.
    /// @dev Inner failure consumes nonce, quotas and session calls. Sponsorship covers execution gas only.
    function execute(ForwardRequest calldata req, bytes calldata signature)
        external nonReentrant whenNotPaused returns (bool success, bytes memory ret)
    {
        _validate(req);
        if (req.nonce != nonces[req.from]) revert InvalidNonce();

        // Commit replay protection before stateful external interactions (session/quota/vault).
        nonces[req.from] = req.nonce + 1;
        _authenticate(req, signature);

        uint256 maxCost = (req.gas + GAS_OVERHEAD) * req.maxFeePerGas;
        uint256 day = quotaGuard.consume(req.appId, req.from, req.gas, maxCost);
        vault.reserve(req.appId, maxCost);

        uint256 gasUsed;
        (success, ret, gasUsed) = _relay(req);

        uint256 effectivePrice = tx.gasprice < req.maxFeePerGas ? tx.gasprice : req.maxFeePerGas;
        uint256 actualCost = gasUsed * effectivePrice;

        vault.settle(req.appId, msg.sender, maxCost, actualCost);
        quotaGuard.refundSpend(req.appId, day, maxCost - actualCost);

        emit ExecutedRequest(
            req.appId, req.from, req.to, req.nonce, success, gasUsed, actualCost, msg.sender
        );
    }

    /// @notice Caller-relative signature/policy/session preflight; caller must be an allowed relayer.
    /// @dev Does not predict target success, transaction gas supply, funding or quota races.
    /// The MVP only accepts zero-value requests.
    function verify(ForwardRequest calldata req, bytes calldata signature) external view returns (bool) {
        if (paused() || !_basicChecks(req) || nonces[req.from] != req.nonce || req.nonce == type(uint256).max) return false;
        ISponsorRegistry.Policy memory p = registry.getPolicy(req.appId);
        if (req.gas == 0 || req.gas > p.maxGasPerTx || req.maxFeePerGas > p.maxFeePerGas
            || req.maxFeePerGas == 0 || tx.gasprice > req.maxFeePerGas) return false;
        (address signer, ECDSA.RecoverError err,) = ECDSA.tryRecover(_requestDigest(req), signature);
        if (err != ECDSA.RecoverError.NoError || signer == address(0)) return false;
        return signer == req.from || sessionManager.isCallAllowedForSession(
            req.from, signer, req.appId, req.to, bytes4(req.data[:4]), 0);
    }

    /// @notice Return the EIP-712 domain separator (chainId and verifyingContract included).
    function DOMAIN_SEPARATOR() external view returns (bytes32) { return _domainSeparatorV4(); }

    function _validate(ForwardRequest calldata req) private view {
        // MVP sponsorship covers execution gas only; never let a signed request spend relayer QMS as call value.
        if (req.value != 0) revert ValueMismatch();
        if (!registry.isActive(req.appId)) revert InactiveApp();
        if (!registry.isRelayer(req.appId, msg.sender)) revert UnauthorizedRelayer();
        if (block.timestamp > req.deadline) revert RequestExpired();
        ISponsorRegistry.Policy memory p = registry.getPolicy(req.appId);
        if (req.maxFeePerGas == 0 || tx.gasprice > req.maxFeePerGas || req.maxFeePerGas > p.maxFeePerGas) {
            revert InvalidFee();
        }
        if (req.gas == 0 || req.gas > p.maxGasPerTx) revert InvalidGasLimit();
        if (req.from == address(0)) revert InvalidSigner();
        if (req.data.length < 4 || _protocolTarget(req.to)
            || !registry.isCallAllowed(req.appId, req.to, bytes4(req.data[:4]))) revert CallNotAllowed();
    }

    function _basicChecks(ForwardRequest calldata req) private view returns (bool) {
        return req.from != address(0) && req.value == 0 && req.data.length >= 4 && !_protocolTarget(req.to)
            && block.timestamp <= req.deadline && registry.isActive(req.appId)
            && registry.isRelayer(req.appId, msg.sender)
            && registry.isCallAllowed(req.appId, req.to, bytes4(req.data[:4]));
    }

    function _protocolTarget(address target) private view returns (bool) {
        return target == address(0) || target == address(this) || target == address(registry)
            || target == address(vault) || target == address(quotaGuard) || target == address(sessionManager);
    }

    function _authenticate(ForwardRequest calldata req, bytes calldata signature) private {
        address signer = ECDSA.recover(_requestDigest(req), signature);
        if (signer == address(0)) revert InvalidSigner();
        if (signer != req.from) {
            sessionManager.consumeCall(req.from, signer, req.appId, req.to, bytes4(req.data[:4]), 0);
        }
    }

    function _requestDigest(ForwardRequest calldata req) private view returns (bytes32) {
        return _hashTypedDataV4(keccak256(abi.encode(FORWARD_REQUEST_TYPEHASH, req.appId, req.from, req.to,
            req.value, req.gas, req.maxFeePerGas, req.nonce, req.deadline, keccak256(req.data))));
    }

    function _relay(ForwardRequest calldata req) private returns (bool success, bytes memory ret, uint256 gasUsed) {
        // Allocate/copy calldata before the EIP-150 check, so a large input cannot consume its buffer.
        bytes memory payload = abi.encodePacked(req.data, req.from);
        uint256 callGas = req.gas;
        uint256 callValue = 0;
        address target = req.to;
        // ceil(gas * 64 / 63), plus CALL (including new-account/value) costs.
        if (gasleft() < callGas + (callGas + 62) / 63 + CALL_GAS_BUFFER) revert InsufficientGas();
        uint256 gasBefore = gasleft();
        uint256 gasAfter;
        assembly ("memory-safe") {
            success := call(callGas, target, callValue, add(payload, 0x20), mload(payload), 0, 0)
            gasAfter := gas()
            // OZ-style EIP-150 protection: no settlement if the relayer starved the inner call.
            if lt(gasAfter, div(callGas, 63)) { revert(0, 0) }
            ret := mload(0x40)
            let size := returndatasize()
            mstore(ret, size)
            returndatacopy(add(ret, 0x20), 0, size)
            mstore(0x40, and(add(add(ret, 0x3f), size), not(0x1f)))
        }
        // Snapshot excludes return-data copying; overhead remains a fixed upper-bounded estimate.
        gasUsed = gasBefore - gasAfter + GAS_OVERHEAD;
        uint256 cap = callGas + GAS_OVERHEAD;
        if (gasUsed > cap) gasUsed = cap;
    }
}
