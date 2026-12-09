# Integration guide

## 1. Make your contract a recipient

Trust the `QMSForwarder` and read the user through ERC-2771.

```solidity
import {ERC2771Context} from "@openzeppelin/contracts/metatx/ERC2771Context.sol";

contract MyApp is ERC2771Context {
    constructor(address forwarder) ERC2771Context(forwarder) {}
    function doThing() external { address user = _msgSender(); /* ... */ }
}
```

See `contracts/examples/GaslessCounter.sol`.

## 2. Register the application

In the Sponsor Console connect the sponsor wallet and choose Register Application, or use the API to build the transaction:

```
POST /api/apps  { "name": "My dApp", "sponsor": "0x...", "policy": { ... }, "from": "0x..." }
```

Policy fields: `dailyTxQuota`, `perUserDailyTxQuota`, `dailyGasQuota` (gas units), `dailyReimbursementCap` (wei), `maxGasPerTx`, `maxFeePerGas` (wei), `expiry` (unix seconds, 0 for none). Rules enforced by the contract: `maxGasPerTx > 0`, `maxFeePerGas > 0`, `dailyTxQuota > 0`, `perUserDailyTxQuota <= dailyTxQuota`, `maxGasPerTx <= dailyGasQuota`.

## 3. Configure access and fund

1. Allow your contract and the functions to sponsor.
2. Authorize the relayer address shown by `GET /api/health` (`relayer.address`).
3. Deposit QMS.
4. Activate sponsorship.

## 4. Gasless calls from your frontend

```ts
import { createQMSGasStation, createEncryptedBrowserSessionStore } from '@qms/gas-station'

const gasStation = createQMSGasStation({
  chainId: 19480,
  appId: 'YOUR_APP_ID',
  relayerUrl: 'https://your-relayer.example.com',
  abis: { [MY_CONTRACT.toLowerCase()]: myAbi },
  sessionStore: createEncryptedBrowserSessionStore(),
})

await gasStation.activateSession({
  wallet, // viem WalletClient
  permissions: [{ contract: MY_CONTRACT, functions: ['doThing'], abi: myAbi }],
  expiresIn: 86400,
  maxCalls: 20,
})

const { relay, explorerUrl } = await gasStation.execute({ contract: MY_CONTRACT, functionName: 'doThing' })
```

`execute` resolves when the transaction is mined (`waitFor: 'INCLUDED'`), or at `FINALIZED` if requested. It throws `QMSGasStationError` with `code` `QUOTA_EXCEEDED`, `CALL_NOT_ALLOWED`, `SESSION_EXPIRED` and so on. `REJECTED` requests cost nothing.

Notes:

- Requests from one SDK instance are serialized because the user nonce is sequential.
- Without `activateSession`, pass `wallet` to `execute` to sign each request with the wallet directly (one prompt per call).
- To revoke: `gasStation.revokeSession({ wallet })`.

## 5. Verify

Every included request has a transaction hash. Open it on QMSScan (`https://testnet.qmsscan.io/tx/<hash>`) and check the `ExecutedRequest` event on the forwarder: it shows the original user, recipient, success flag, gas used and reimbursed cost.

## Local rehearsal

`bun run e2e:local` starts a local chain with id 19480, deploys, starts the relayer and runs the full acceptance flow. It touches no live network.
