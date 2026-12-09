# Architecture

QMS Gas Station is a set of contracts, a relayer and an SDK. The contracts are the security boundary. The relayer and the frontend are conveniences that can be replaced or bypassed without weakening any limit.

## Contracts (`contracts/`)

| Contract | Responsibility |
| --- | --- |
| `SponsorRegistry` | Applications, sponsor ownership (two-step transfer), policy, allowed contracts and function selectors, authorized relayers. |
| `SponsorVault` | Per-application native QMS balances, reservations, relayer credits, sponsor withdrawals. |
| `QuotaGuard` | UTC daily buckets: application transactions, per-user transactions, gas units (charged at the signed gas limit) and reimbursement cap. |
| `QMSForwarder` | EIP-712 `ForwardRequest` verification and ERC-2771 execution. Orchestrates registry, quota guard, vault and sessions. |
| `SessionManager` | Restricted session keys: signed authorization, allowed (contract, selector) pairs, expiry, call limit, revocation. |
| `examples/GaslessCounter` | Minimal ERC-2771 recipient used by the playground and tests. |

Wiring is one-time and owner-only: `vault.setForwarder`, `quotaGuard.setConsumer`, `sessionManager.setForwarder`, `sessionManager.setProtocolContracts`. See `contracts/script/DeployQMSGasStation.s.sol`.

## ERC-2771 execution flow

1. The user (or a session key) signs a `ForwardRequest` binding `appId, from, to, value, gas, maxFeePerGas, nonce, deadline, data`. The EIP-712 domain includes the chain id and the forwarder address.
2. The relayer calls `QMSForwarder.execute(request, signature)` and pays the network fee.
3. The forwarder checks, in order: application active, caller is an authorized relayer for the application, deadline, fee cap and gas cap against the policy, allowed contract and selector, protocol contracts are never valid targets, `msg.value == value`.
4. The nonce is consumed before any external call. The signature is recovered. If the signer is not `from`, `SessionManager.consumeCall` must accept it.
5. `QuotaGuard.consume` charges all four quotas atomically. `SponsorVault.reserve` locks `(gas + GAS_OVERHEAD) * maxFeePerGas`.
6. The forwarder calls the recipient with `data ++ from` (ERC-2771) and a gas stipend equal to the signed `gas`.
7. Settlement: `gasUsed = measured + GAS_OVERHEAD` (capped), `actualCost = gasUsed * min(tx.gasprice, maxFeePerGas)`. The vault moves `actualCost` from the application's balance to the relayer's claimable credits and releases the rest. The unused part of the reimbursement quota is returned.
8. If the recipient call reverted, the request still counts (the relayer already paid) and `ExecutedRequest.success` is false.

## Reimbursement accounting

A contract cannot see the gas of its own outer transaction. The forwarder therefore measures the inner call with `gasleft()` and adds a fixed `GAS_OVERHEAD` (200,000) for intrinsic gas, calldata, signature recovery and bookkeeping. This is an upper-bounded estimate, not the receipt cost. The relayer stores both numbers per request (`reimbursedWei` from the event, `relayerCostWei` from the receipt) and exposes their difference as `reconciliationDeltaWei`.

On a local run, a warm request cost about 170k gas in total and the first request of a UTC day (cold quota storage) about 290k, so reimbursement was roughly 20 percent above cost on warm requests and 20 percent below on the first request of the day. Re-measure on QMS before relying on the constant.

## Session flow

1. The SDK generates a session key pair in the browser.
2. The user signs `SessionAuthorization(user, sessionKey, appId, permissionsHash, expiry, maxCalls, salt)`. `permissionsHash = keccak256(abi.encode(address[] targets, bytes4[] selectors))`.
3. The relayer submits `registerSession`. The contract verifies the user's signature, so the relayer cannot alter the permissions.
4. Later requests are signed by the session key with `from = user`. The forwarder calls `consumeCall`, which requires: not revoked, not expired, calls remaining, same application, zero native value, and an allowed (contract, selector) pair.
5. Revocation is `revokeSession` (user transaction) or `revokeSessionWithSig` (gasless, EIP-712 with a per-user revoke nonce).

## Relayer (`apps/relayer`)

`RECEIVED -> VALIDATING -> SIMULATING -> SUBMITTED -> INCLUDED -> FINALIZED`, with `REJECTED` (refused before submission, no gas spent) and `EXECUTION_FAILED` (mined and reverted, or the sponsored call reverted). A request is only reported successful from receipts and the `ExecutedRequest` event, never because the API accepted it.

- Validation: size limits, deadline, signature recovery, application active, relayer authorized, call allowed, nonce, quota and funds read from chain, gas price against the signed fee cap, relayer balance.
- Simulation: `eth_call` of `execute`, rejecting requests whose sponsored call would revert, then gas estimation with a buffer.
- Submission: a single dedicated wallet, serialized sends with an explicit nonce that is re-synced after any failure.
- Monitor: polls receipts, tracks confirmations to finality, reconciles reimbursement, watches the relayer balance.

## SDK (`packages/sdk`)

`createQMSGasStation` exposes `activateSession`, `execute`, `waitForRelay`, `getQuota`, `getSessionStatus` and `revokeSession`, with structured `QMSGasStationError` codes.

## Planned adapters

- ERC-4337: a paymaster that reuses `SponsorRegistry`, `SponsorVault` and `QuotaGuard`. Not implemented.
- EIP-7702: delegated execution. QMS support for type-4 transactions is not verified. Not implemented.
