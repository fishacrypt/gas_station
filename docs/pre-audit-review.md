# Pre-Audit Security Review

**Repository:** `fishacrypt/gas_station`  
**Review type:** Limited manual source review  
**Scope reviewed:** Core Solidity contracts and selected relayer/API code on the default branch  
**Purpose:** Identify issues and evidence gaps to address before commissioning an independent audit.

> This is not an independent security audit, formal verification, penetration test, or deployment attestation. No exploitability guarantee is made. The review was performed from source inspection; it does not replace running the full test suite, inspecting deployed bytecode, or obtaining an independent auditor's report.

## Scope

The review inspected:

- `contracts/QMSForwarder.sol`
- `contracts/QuotaGuard.sol`
- `contracts/SessionManager.sol`
- `contracts/SponsorRegistry.sol`
- `contracts/SponsorVault.sol`
- `apps/relayer/src/services/relay.ts`
- `apps/relayer/src/api/validation.ts`
- `apps/relayer/src/api/router.ts`
- `apps/relayer/src/api/http.ts`
- `apps/relayer/src/config.ts`
- `apps/relayer/src/signer/relayerSigner.ts`
- Relevant Foundry tests for forwarder execution, quotas, and vault accounting.

## Positive controls observed in source

The inspected implementation includes several useful safeguards:

1. **Signed request domain and replay protection:** Forward requests use EIP-712 domain separation; the forwarder checks sequential user nonces and deadlines.
2. **Relayer authorization:** The forwarder checks that the submitting address is authorized for the application.
3. **Call allowlisting:** Sponsored calls must target an allowed contract and function selector; protocol contracts are excluded as targets.
4. **Zero-value sponsorship:** The MVP rejects non-zero call value in both relayer validation and the forwarder.
5. **On-chain quota checks:** Application transaction, per-user transaction, gas, and reimbursement caps are consumed inside the forwarder execution path.
6. **Session restrictions:** Session authorization is signed by the user, scoped to an app and explicit target/selector permissions, and bounded by expiry and maximum calls.
7. **Vault accounting protections:** Reservations are checked before execution; settlement is bounded by the reservation; sponsor withdrawals and relayer credit claims use reentrancy protection.
8. **Relayer request handling:** The inspected service validates signatures and on-chain state, simulates before submission, applies calldata/body limits, and uses idempotency handling.
9. **Operational hardening:** Configuration validation, chain-ID verification, a serialized signer nonce queue, and configurable CORS/rate limiting are present in the inspected code.

These are source-level observations, not independent proof that every path is correct.

## Findings and follow-up items

### R1 — Reimbursement estimate needs calibration against receipts

**Priority:** Medium — economic/accounting accuracy  
**Status:** Follow-up required

The forwarder estimates reimbursable gas using a fixed `GAS_OVERHEAD` plus measured execution gas, capped by the signed gas limit plus overhead. The contract comments explicitly describe this as an estimate rather than exact receipt cost.

In the captured Playground transaction:

| Metric | Reported amount |
| --- | ---: |
| Gas paid by relayer | 0.0000187602 QMS |
| Reimbursed from vault | 0.0000231127 QMS |
| Difference | 0.0000043525 QMS |
| Reimbursement above reported gas payment | Approximately 23.2% |

This is one observed transaction, not a representative sample and not proof of a contract defect. It does show that the estimate can exceed the reported network fee.

**Recommended action:**
- Collect receipt-level comparisons across several successful calls, including cold and warm quota slots and different target gas profiles.
- Record actual relayer transaction `gasUsed × effectiveGasPrice` and the corresponding on-chain reimbursement for each request.
- Review the fixed overhead and any buffer against those measurements.
- Document the sponsor-facing reimbursement formula and disclose that it is estimated until the calibration is complete.
- Add regression tests for the maximum reimbursement bound and receipt reconciliation.

### R2 — Rate limiting and idempotency are process-local

**Priority:** Medium — deployment/availability  
**Status:** Known limitation; constrain deployment

The HTTP rate limiter is in-memory, and the relay idempotency database is local to the configured database. The security documentation already notes that horizontal scaling requires shared state and that multiple instances must not share one relayer key without coordinated nonce management.

**Recommended action:**
- Keep exactly one relayer instance for the current deployment.
- Keep its SQLite database on persistent storage.
- Before horizontal scaling, move rate limiting and idempotency coordination to shared durable infrastructure and design a single-writer or distributed nonce strategy.

### R3 — Administrative key and ownership operations need operational controls

**Priority:** High — key-management process  
**Status:** Operational follow-up required

The contracts use owner-controlled administration for wiring and global pause controls, and the sponsor controls each application's policy, allowlist, relayers, activation, and ownership transfer. The source uses two-step ownership for protocol contracts, but source code cannot establish how deployed owner keys are stored or governed.

**Recommended action:**
- Confirm the current owner of every deployed administrative contract.
- Move protocol ownership to a hardware-backed multisig before any production-value deployment.
- Document signer separation, backup/recovery, rotation, emergency pause, and ownership acceptance procedures.
- Keep sponsor application ownership separate from protocol administration.

### R4 — Independent audit and deployed-bytecode verification remain outstanding

**Priority:** High — release gate  
**Status:** Open

The repository's security documentation states that the contracts have not been independently audited. This source review does not verify that deployed bytecode matches the reviewed source or that the deployed configuration is correct.

**Recommended action:**
- Pin the exact source commit and compiler/dependency versions for audit.
- Verify deployed bytecode and constructor/configuration values for all six contracts using a supported explorer verification process or reproducible build comparison.
- Commission an independent Solidity audit covering the contracts, SDK signing/session flows, and relayer trust boundary.
- Resolve all audit findings and publish the final report before mainnet use.

## Pre-audit checklist

- [ ] Freeze an audit candidate commit and tag it.
- [ ] Re-run Foundry unit, fuzz, and invariant tests against that exact commit.
- [ ] Run the repository's typecheck/lint and build checks.
- [ ] Reconcile relayer receipts against vault credits over a representative sample.
- [ ] Confirm all deployed contract addresses, owners, one-time wiring, and active application policy from chain state.
- [ ] Verify source-to-bytecode correspondence for deployed contracts.
- [ ] Commission independent review and resolve findings.
- [ ] Keep the current deployment explicitly testnet-only until the release gates are satisfied.

## Current conclusion

The inspected source contains meaningful controls for signatures, permissions, quota enforcement, and vault settlement. This limited review did not establish a confirmed exploitable vulnerability, but it is not sufficient to conclude that the system is secure or production-ready.

The clearest immediate engineering follow-up is reimbursement calibration. The main release gate remains independent audit plus deployed-bytecode/configuration verification.

See also: [Security model and known limitations](./security.md) and [QMS Testnet validation record](./testnet-validation.md).
