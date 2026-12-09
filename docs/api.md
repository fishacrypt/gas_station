# Relayer API

Base path `/api`. JSON in, JSON out. Errors: `{ "error": { "code", "message", "details?" } }`. Rate limited per IP (`429` with `Retry-After`).

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/api/health` | RPC status, relayer address and balance, claimable credits, database, contract addresses. `status` is `degraded` when RPC is down or the relayer balance is below `MIN_RELAYER_BALANCE_WEI`. |
| POST | `/api/apps` | Body `{ name, sponsor, policy, from? }`. Returns `{ transaction: {chainId,to,data,value}, simulated }`. Sponsor wallet signs it. |
| GET | `/api/apps/:id` | App, policy, vault balances, relayer authorization, today's usage. |
| POST | `/api/apps/:id/deposit` | `{ amountQms \| amountWei, from? }` returns an unsigned transaction. |
| POST | `/api/apps/:id/activate` | `{ active: boolean, from? }` returns an unsigned transaction. |
| PUT | `/api/apps/:id/policy` | `{ policy, from? }` returns an unsigned transaction. |
| GET | `/api/apps/:id/usage` | Relayer-recorded totals and today's onchain usage. |
| GET | `/api/apps/:id/quota?user=0x..` | Remaining quota today: `appTx`, `userTx`, `gasUnits`, `reimbursementWei`. |
| POST | `/api/sessions` | `{ authorization, targets, selectors, signature }`. Relayer submits `registerSession`. Returns `{ txHash, status: CONFIRMED \| PENDING \| REVERTED }`. |
| DELETE | `/api/sessions/:user::sessionKey` | `{ deadline, signature }`. Relayer submits `revokeSessionWithSig`. |
| POST | `/api/relay` | `{ request, signature, idempotencyKey? }` (or `Idempotency-Key` header). `202 { relay }` when submitted, `422/503 { error, relay }` when rejected. |
| GET | `/api/relay/:id` | One relay record. |
| GET | `/api/relay?appId=&user=&limit=` | Recent relay records. |
| GET | `/api/stats?appId=` | Counts by status and summed reservation, reimbursement and relayer cost. |

Sponsor endpoints only build transactions. The relayer never signs for a sponsor.

## ForwardRequest JSON

All numbers are decimal strings: `appId, from, to, value, gas, maxFeePerGas, nonce, deadline, data`.

## Relay statuses

`RECEIVED`, `VALIDATING`, `SIMULATING`, `SUBMITTED`, `INCLUDED`, `FINALIZED`, `REJECTED`, `EXECUTION_FAILED`.

- `REJECTED`: refused before anything went onchain. `rejectionCode` says why.
- `EXECUTION_FAILED`: `failureKind` is `TX_REVERTED` (the relayer transaction reverted) or `INNER_CALL_FAILED` (the sponsored call reverted inside the recipient; quota consumed, relayer reimbursed).
- `INCLUDED` becomes `FINALIZED` after `FINALITY_CONFIRMATIONS` confirmations.

## Idempotency

The same request and signature always maps to the same relay record. Reusing an idempotency key with a different request returns `409 IDEMPOTENCY_CONFLICT`. A request rejected only for transient reasons (`RPC_UNAVAILABLE`, `RELAYER_UNDERFUNDED`, `INTERNAL`) can be sent again.

## Error codes

`BAD_REQUEST`, `WRONG_CHAIN`, `CALLDATA_TOO_LARGE`, `GAS_LIMIT_EXCEEDED`, `FEE_TOO_LOW`, `FEE_CAP_EXCEEDED`, `REQUEST_EXPIRED`, `APP_INACTIVE`, `RELAYER_NOT_AUTHORIZED`, `CALL_NOT_ALLOWED`, `INVALID_NONCE`, `INVALID_SIGNATURE`, `QUOTA_EXCEEDED`, `INSUFFICIENT_SPONSOR_FUNDS`, `SIMULATION_FAILED`, `RELAYER_UNDERFUNDED`, `RPC_UNAVAILABLE`, `RATE_LIMITED`, `NOT_FOUND`, `IDEMPOTENCY_CONFLICT`, `INTERNAL`. Descriptions are in `packages/shared/src/api.ts`.
