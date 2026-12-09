# Security

This document describes the protections that exist, what was tested, and what is known to be limited. It is not an independent audit. Obtain one before any mainnet use.

## Threat model

| Actor | Can | Cannot |
| --- | --- | --- |
| Malicious user | Spend their own per-user quota on allowed calls | Exceed quotas, call other contracts or selectors, replay a request, impersonate another user |
| Malicious relayer (authorized) | Censor or delay requests, withhold submission | Exceed any quota, spend another application's funds, change a signed request, forge a session |
| Malicious relayer (unauthorized) | Nothing sponsored | Execute any request: `UnauthorizedRelayer` |
| Malicious sponsor | Change policy of their own application | Touch another application's funds or quotas |
| Session key holder | Make allowed calls until expiry or call limit | Withdraw funds, change policy or ownership, send value, widen permissions |
| Compromised backend | Submit anything it can sign as a relayer | Bypass onchain quotas (proven by tests that submit directly from an authorized relayer) |

## Signature validation and replay protection

- EIP-712 with domain separation by chain id and verifying contract. Request and session types are fixed in the contracts.
- Sequential per-user nonces shared by direct and session signatures, incremented before any external interaction.
- Deadline on every request. Sessions have an expiry. Each session authorization has a salt that can be used once.
- OpenZeppelin ECDSA (rejects malleable signatures). Signers are EOAs. Smart-contract wallets (ERC-1271) are not supported.

## Quota enforcement

`QuotaGuard.consume` runs inside `execute`, in the same transaction as the call. It uses UTC day buckets and charges the signed gas limit, not the gas actually used. Many relayers, many sessions of one user, or replays do not bypass it. Tests: `GaslessIntegration.t.sol` and `QuotaGuard.t.sol`.

Limit: per-user quotas are per address. A user with many addresses gets many per-user allowances. The application-wide transaction, gas and reimbursement caps are the real ceiling.

## Sponsor accounting

- Balances are per application. `reserve` fails when `balance - reserved` is too small. Withdrawals can only take the available part.
- Relayers receive pull-payment credits, claimed with `claimCredits` (checks-effects-interactions, `nonReentrant`).
- Invariant tested over 128,000 randomized calls: `vault.balance == sum(app balances) + sum(relayer credits)`. A forced transfer (selfdestruct from another contract) can raise the vault balance above the sum; it is not credited to anyone.

## Session security

Session keys are generated client-side and never sent to the relayer. The SDK stores them AES-GCM encrypted with a non-extractable key in IndexedDB, or in memory only. This protects against casual disclosure, not against script injected into your own origin. Keep sessions short and narrow, and avoid allowing value-moving functions.

## Relayer hardening

Environment-only secrets, startup configuration validation, wrong-chain refusal, body and calldata size limits, per-IP rate limiting, idempotency keys, simulation before submission, balance monitoring, serialized nonce management.

## Known limitations

- Reimbursement is an estimate (see `architecture.md`). The relayer can be under or over paid per request.
- Session registration and revocation gas is paid by the relayer and is not reimbursed from a vault. Rate limits and the application-active and relayer-authorized checks bound the abuse.
- The relayer rate limiter and idempotency store are per process. Running several relayer instances needs a shared store, and one wallet must not be used by two instances.
- A stuck relayer transaction is not replaced automatically. Restarting re-syncs the nonce.
- `execute` copies the recipient's return data. A recipient that returns huge data costs the relayer gas (sponsors control which recipients are allowed).
- Not audited. Static analysis and an independent review are still required.
- Owner keys (`Ownable2Step`) control wiring and the global pause. Use a multisig. Renouncing ownership of the forwarder is disabled.


## Sponsored call value policy (MVP)

The first release sponsors gas only. Every `QMSForwarder.execute` request must have `req.value == 0`; the relayer rejects non-zero values before RPC simulation, and the contract enforces the same rule. This prevents a user-signed request from making the relayer fund a native-QMS transfer to an arbitrary target. Payable sponsored calls require a separately designed, sponsor-funded value budget and are not supported in this release.

## Proxy headers and rate limiting

The relayer uses the direct peer IP for rate limiting by default. Set `TRUST_PROXY_HEADERS=true` only when the service is behind a trusted ingress that overwrites `X-Forwarded-For`; otherwise clients could spoof that header and evade per-IP limits. Configure `CORS_ORIGINS` as an exact comma-separated origin allowlist. Avoid `*` in production.
