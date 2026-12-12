# QMS Gas Station

Gas sponsorship infrastructure for QMS. Application developers fund an application once, set limits, and activate sponsorship. Their users then run permitted actions without holding QMS for gas, while smart contracts enforce every sponsorship limit.

**Activate once. Run gasless afterwards.**

## What it does

- Sponsors register an application, deposit QMS, set daily quotas, fee and gas caps, and choose which contracts and functions are sponsored.
- Users authorize a restricted, expiring session once. Later actions need no wallet prompt and no QMS.
- A relayer pays the network fee and is reimbursed from the sponsor's deposit.
- Quotas, allowed calls, nonces, deadlines and session limits are enforced onchain, so a compromised backend cannot exceed them.
- Dashboard: overview, sponsor console, applications, developer portal, gasless playground, analytics, documentation.

Execution mode today: ERC-2771 trusted forwarder. ERC-4337 and EIP-7702 are planned and not implemented.

Network: QMS Testnet, chain id 19480. Nothing is deployed by default. See `docs/deployment.md`.

## Live QMS Testnet instance

- **App:** https://qmsgas.vercel.app/
- **Playground:** https://qmsgas.vercel.app/playground
- **Sponsor Console:** https://qmsgas.vercel.app/sponsor
- **Developer Portal:** https://qmsgas.vercel.app/developers
- **Relayer health:** https://qms-gas-station-relayer.onrender.com/api/health

The deployed MVP has completed an end-to-end QMS Testnet exercise covering sponsor setup, session authorization, relayed execution, vault reimbursement reporting, and an exhausted-quota rejection.

**All six deployed contracts are source-verified on QMSScan** using Solidity 0.8.28, Cancun EVM, optimizer enabled, and 200 optimizer runs.

- [QMS Testnet validation record](docs/testnet-validation.md) — contract addresses, verification links, transaction evidence and validation scope.
- [Architecture](docs/architecture.md) — system diagram, contract responsibilities and request lifecycle.
- [Live deployment and operations](docs/deployment.md) — current public endpoints, contract references and deployment notes.
- [Gasless demo runbook](docs/demo-runbook.md) — concise reproduction steps and evidence checklist.

## Security review status

A limited manual source review and pre-audit checklist are available in [Pre-Audit Security Review](docs/pre-audit-review.md). This is not an independent audit. Independent security audit and broader release-readiness checks remain necessary before mainnet use. See also [Security](docs/security.md).

## Reimbursement calibration

The relayer compares actual receipt fees with on-chain vault reimbursements. See [Reimbursement Formula and Receipt Reconciliation](docs/reimbursement-reconciliation.md) for the formula, API queries, sample requirements, and calibration decision rules. Do not change the deployed overhead until a representative receipt sample has been analyzed.

## Tech stack

Solidity 0.8.28 and Foundry, OpenZeppelin. Bun and TypeScript relayer with SQLite. React, Vite, Tailwind CSS, wagmi, viem and React Router for the web app. TypeScript SDK.

## Layout

```
contracts/          Solidity sources, tests (contracts/test), deploy script (contracts/script)
apps/relayer/       REST API, signer, simulator, receipt monitor
packages/sdk/       @qms/gas-station
packages/shared/    chain config, EIP-712 types, API types
packages/abi/       generated ABIs
src/                web app (Vite root)
docs/               architecture, security, integration, API, deployment,
                    testnet validation, demo runbook, pre-audit review,
                    reimbursement reconciliation
```

## Development

Prerequisites: Bun, Foundry.

```bash
bun install
cp .env.example .env     # fill in values, never commit it
bun run dev              # web app on :5173
bun run server           # relayer on :8787 (needs contract addresses and a funded relayer key)
```

The web app proxies `/api` to the relayer on port 8787.

### Environment variables

Listed with purposes in `.env.example`. Server: `QMS_RPC_URL`, `QMS_CHAIN_ID`, `QMS_EXPLORER_URL`, `RELAYER_PRIVATE_KEY`, `DEPLOYER_PRIVATE_KEY`, `SPONSOR_REGISTRY_ADDRESS`, `SPONSOR_VAULT_ADDRESS`, `QMS_FORWARDER_ADDRESS`, `QUOTA_GUARD_ADDRESS`, `SESSION_MANAGER_ADDRESS`, `GASLESS_COUNTER_ADDRESS`, `DATABASE_URL`, `PORT`, `CORS_ORIGINS` (exact comma-separated origins; avoid `*` in production), `TRUST_PROXY_HEADERS` (only behind a trusted proxy), `MAX_CALLDATA_BYTES`, `MAX_BODY_BYTES`, `MAX_GAS_PER_REQUEST`, `RATE_LIMIT_PER_MINUTE`, `MIN_RELAYER_BALANCE_WEI`, `FINALITY_CONFIRMATIONS`, `MONITOR_INTERVAL_MS`, `GAS_BUFFER_BPS`. Web: `VITE_QMS_RPC_URL`, `VITE_QMS_CHAIN_ID`, `VITE_QMS_EXPLORER_URL`, `VITE_RELAYER_URL`, `VITE_SPONSOR_REGISTRY_ADDRESS`, `VITE_SPONSOR_VAULT_ADDRESS`, `VITE_QMS_FORWARDER_ADDRESS`, `VITE_QUOTA_GUARD_ADDRESS`, `VITE_SESSION_MANAGER_ADDRESS`, `VITE_GASLESS_COUNTER_ADDRESS`, `VITE_QMS_APP_ID`. In Arc Studio, `RPC_PROXY_*` values are optional and unused by the relayer.

## Testing

```bash
forge test               # contract tests (unit, fuzz, invariant)
bun run e2e:local        # full flow on a local chain with id 19480: deploy, relayer, SDK
bun run check            # lint and typecheck
```

## Build and deploy

```bash
forge build
bun run build            # web app
bun run sdk:build        # SDK bundle
bun run contracts:deploy # forge script against $QMS_RPC_URL, needs PRIVATE_KEY
```

Read `docs/security.md` for limitations. The contracts have not been independently audited.
