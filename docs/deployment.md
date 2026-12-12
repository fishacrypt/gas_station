# Deployment and Live Testnet Reference

This document distinguishes the currently running QMS Testnet instance from the steps required to deploy a separate instance. The live addresses below describe the existing MVP; they are not deployment defaults.

## Current public instance

| Component | Live resource |
| --- | --- |
| Network | QMS Testnet, chain ID 19480 |
| RPC | https://rpc.testnet.qms.finance |
| Explorer | https://testnet.qmsscan.io |
| Frontend | https://qmsgas.vercel.app/ |
| Playground | https://qmsgas.vercel.app/playground |
| Sponsor Console | https://qmsgas.vercel.app/sponsor |
| Developer Portal | https://qmsgas.vercel.app/developers |
| Relayer API | https://qms-gas-station-relayer.onrender.com |
| Relayer health | https://qms-gas-station-relayer.onrender.com/api/health |

### Deployed contracts

| Contract | Address | QMSScan |
| --- | --- | --- |
| SponsorRegistry | `0x2d7dd38d2ce2ff1862ec1b62651db84eb4516251` | [Code](https://testnet.qmsscan.io/address/0x2d7dd38d2ce2ff1862ec1b62651db84eb4516251#code) |
| SponsorVault | `0x8c2290caf7d833bc507e20a187c2443e07567926` | [Code](https://testnet.qmsscan.io/address/0x8c2290caf7d833bc507e20a187c2443e07567926#code) |
| QuotaGuard | `0x1ac5f38a66cb0854f76c3564679538b71de3a0ff` | [Code](https://testnet.qmsscan.io/address/0x1ac5f38a66cb0854f76c3564679538b71de3a0ff#code) |
| SessionManager | `0x974afdc4808fb75c2935e703b0243b69f0191568` | [Code](https://testnet.qmsscan.io/address/0x974afdc4808fb75c2935e703b0243b69f0191568#code) |
| QMSForwarder | `0x42d840abd5960138bd96bfece9f61ec91e6d0e6f` | [Code](https://testnet.qmsscan.io/address/0x42d840abd5960138bd96bfece9f61ec91e6d0e6f#code) |
| GaslessCounter | `0x998ca28a476c30acbf712a8efd7b2930630fe6cd` | [Code](https://testnet.qmsscan.io/address/0x998ca28a476c30acbf712a8efd7b2930630fe6cd#code) |

All six contracts were reported as source-verified on QMSScan with Solidity 0.8.28, Cancun EVM, optimizer enabled, 200 runs. See [Testnet Validation](./testnet-validation.md).

## Architecture and trust boundaries

See [Architecture](./architecture.md) for the system diagram and request lifecycle.

- **On-chain contracts:** authoritative enforcement for app status, relayer authorization, allowed calls, sessions, quotas, reservations and reimbursements.
- **Relayer:** validates and simulates requests, submits transactions, pays QMS gas, monitors receipts and reports relay state. It must not be treated as the policy authority.
- **Frontend and SDK:** sponsor/user interfaces and request construction. They do not replace contract checks.
- **Hosting:** frontend is deployed on Vercel; the relayer is hosted on Render.

## Reproduce a separate deployment

Prerequisites: Bun, Foundry, a QMS Testnet deployer wallet, a separately funded relayer wallet, and hosting accounts for the frontend and relayer.

1. Clone the repository and install dependencies: `bun install`.
2. Copy `.env.example` to `.env`. Set the QMS Testnet RPC, chain ID 19480, deployer key and relayer key. Never commit secrets.
3. Build and deploy contracts using the command in [Deployment](./deployment.md)'s contract section. Record the addresses printed by the script; do not reuse the live instance's addresses for a new deployment.
4. Set the server contract address variables and start the relayer with `bun run server`. Fund its address with QMS for transaction fees.
5. Deploy the frontend with `bun run build` and configure the documented `VITE_` variables to point to the new contracts and relayer URL.
6. In the Sponsor Console, register an application, authorize the relayer, allow the intended recipient functions, deposit QMS and activate sponsorship.
7. Authorize a restricted user session and execute a permitted call in the Playground. Save the resulting transaction hash and inspect it on QMSScan.

For the exact environment variable list and commands, see the repository `.env.example`, [Deployment](./deployment.md) and [Integration Guide](./integration.md).

## Operational notes

- The current Render deployment is on the free compute tier. Do not assume persistent local disk or durable SQLite history across restarts/redeploys. Treat on-chain transactions and events as the durable evidence.
- Run one relayer instance per signing key. The current in-process rate limiting and idempotency protections are not shared across replicas.
- Monitor `/api/health`, relayer QMS balance, RPC connectivity and contract configuration. Health status is a live operational signal and may change.
- Keep deployer/owner keys separate from the relayer key. Use multisig ownership for production deployments.
- This is a QMS Testnet MVP, not a mainnet-ready audited service.

## Evidence

- [Testnet validation record](./testnet-validation.md)
- [Pre-audit security review](./pre-audit-review.md)
- [Reimbursement reconciliation](./reimbursement-reconciliation.md)
