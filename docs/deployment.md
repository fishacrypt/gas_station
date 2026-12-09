# Deployment (QMS Testnet)

Nothing has been deployed by the build. Follow these steps with your own funded wallets.

## 1. Environment

Copy `.env.example` to `.env`. Set `DEPLOYER_PRIVATE_KEY`, `RELAYER_PRIVATE_KEY` (a different key), `QMS_RPC_URL`. Never commit `.env`.

## 2. Contracts

```bash
forge build
forge test
PRIVATE_KEY=$DEPLOYER_PRIVATE_KEY forge script \
  contracts/script/DeployQMSGasStation.s.sol:DeployQMSGasStation \
  --rpc-url $QMS_RPC_URL --broadcast
```

The script refuses to run unless the chain id is 19480 (set `ALLOW_ANY_CHAIN=true` only for local chains). It deploys the five protocol contracts and the example counter, wires them, and prints every address. If you set `OWNER`, that address must call `acceptOwnership()` on all five administrative contracts.

Copy the printed addresses into `.env` (both the server and the `VITE_` variables).

Verification: QMSScan is the explorer. Whether it supports `forge verify-contract` is not verified here. If it exposes an Etherscan or Blockscout compatible API, use `forge verify-contract --verifier blockscout --verifier-url <api-url>`. Otherwise upload the standard JSON input from `contracts/out`.

Export ABIs after any contract change: `bun run abi:export`.

## 3. Fund the relayer

Send QMS to the relayer address (printed on startup and by `GET /api/health`). It pays gas up front and recovers it through vault credits. Keep a float above `MIN_RELAYER_BALANCE_WEI`.

## 4. Relayer (Railway)

- Service root: repository root. Start command: `bun run server`.
- Variables: `QMS_RPC_URL`, `QMS_CHAIN_ID`, `RELAYER_PRIVATE_KEY`, the five contract addresses, `DATABASE_URL`, `CORS_ORIGINS` (comma-separated exact frontend origins; do not use `*` in production), `TRUST_PROXY_HEADERS` (enable only if the hosting proxy overwrites `X-Forwarded-For`), and `PORT` (provided by Railway).
- Attach a persistent volume and point `DATABASE_URL` at it (for example `/data/relayer.db`). Without one, request history is lost on redeploy.
- Run exactly one instance.

## 5. Frontend (Vercel)

- Build command `bun run build`, output `dist`.
- Variables: every `VITE_` entry from `.env.example`. Set `VITE_RELAYER_URL` to the Railway URL.
- Add an SPA rewrite of all paths to `/index.html`.

## 6. First application

1. Sponsor Console: register, authorize the relayer, allow `GaslessCounter.increment()`, deposit, activate.
2. Playground: connect a wallet that holds zero QMS, authorize a session, increment.
3. Open the transaction hash on QMSScan.

## Commands

| Task | Command |
| --- | --- |
| Install | `bun install` |
| Frontend dev | `bun run dev` |
| Relayer | `bun run server` |
| Contracts build / test | `forge build` / `forge test` |
| Local end-to-end | `bun run e2e:local` |
| Lint and types | `bun run check` |
| Frontend build | `bun run build` |
| SDK build | `bun run sdk:build` |
