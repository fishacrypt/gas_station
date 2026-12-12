# Gasless Demonstration Runbook

This runbook describes how to reproduce the existing QMS Testnet demonstration using the public MVP. It is an operator checklist, not a claim that the public service is currently healthy. Confirm the health endpoint before a live session.

## Public endpoints

- App: https://qmsgas.vercel.app/
- Playground: https://qmsgas.vercel.app/playground
- Sponsor Console: https://qmsgas.vercel.app/sponsor
- Relayer health: https://qms-gas-station-relayer.onrender.com/api/health
- Explorer: https://testnet.qmsscan.io/

Network: QMS Testnet, chain ID 19480. The Playground's configured contracts are listed in [the validation record](./testnet-validation.md).

## Demonstration sequence

### Sponsor setup (already completed for App #1)

The existing demo application has already been registered and activated. Its relayer is authorized, GaslessCounter.increment() is allowlisted, and the Sponsor Vault was funded with 3 QMS. Do not repeat these sponsor transactions just to demonstrate a user call.

For a fresh application, use the Sponsor Console to:
1. Connect the sponsor wallet on QMS Testnet.
2. Register an application and configure conservative transaction, gas, fee and reimbursement limits.
3. Authorize the relayer address shown by the relayer health response.
4. Allow only the intended recipient contract and function selector.
5. Deposit QMS into the application's vault and activate sponsorship.

### User gasless call

1. Open the Playground and connect a test wallet on QMS Testnet. The user wallet needs no QMS for the sponsored call; do not fund it as part of the demonstration.
2. Select the configured demo application and the GaslessCounter increment action.
3. Authorize a restricted session when prompted. Review its target/function permissions and expiry before signing.
4. Submit the increment request.
5. Wait for the relay to reach its finalized state. Capture the transaction hash shown by the Playground.
6. Open the hash on QMSScan. Inspect the receipt and the QMSForwarder execution event to confirm the call was included and identify the original user and recipient.

The relayer pays the network transaction fee. The Sponsor Vault reimburses the relayer according to the forwarder's bounded reimbursement calculation. The user's wallet signs authorization/request data but does not submit the sponsored recipient transaction.

### Quota protection demonstration

Use the Playground's controlled quota-exhaustion demonstration only against a disposable test application or the specifically configured demo policy. The previously captured App #1 run returned:

~~~text
#1 REJECTED: onchain quota exhausted. The sponsor cap held.
~~~

A pre-submission rejection may have no transaction hash because the request is refused before broadcast. Do not loosen production policies merely to reproduce this demonstration.

## Evidence to retain

For a reproducible public demonstration, retain:
- QMS Testnet chain ID and date of the run.
- Application ID and the public contract addresses.
- User wallet address (redact if publishing without consent).
- Finalized transaction hash and its QMSScan link.
- Forwarder event showing the original user, recipient, success status and reimbursement.
- Sponsor vault balance before/after and quota state, where available.
- Any quota rejection response, clearly distinguished from a mined transaction.

The existing evidence and transaction references are collected in [QMS Testnet Validation](./testnet-validation.md).

## Important caveats

- Never publish private keys, session private keys, seed phrases, API secrets or unredacted environment files.
- Use a fresh test wallet for public demos. Session keys should be narrowly scoped and short-lived.
- A successful relayer API response alone is not proof of execution; use the finalized receipt and forwarder event.
- A source-verified contract is not an audited contract. This deployment is a testnet MVP, not a mainnet security endorsement.
- The Render free service may not retain local SQLite history across restarts. On-chain transaction receipts and events are the durable evidence.
