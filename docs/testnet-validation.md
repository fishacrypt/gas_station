# QMS Testnet Validation Record

**Status:** Successful end-to-end MVP validation  
**Network:** QMS Testnet  
**Chain ID:** 19480  
**RPC:** https://rpc.testnet.qms.finance  
**Explorer:** https://testnet.qmsscan.io  
**Application:** QMS Gas Station — App #1  
**Frontend:** https://qmsgas.vercel.app/  
**Playground:** https://qmsgas.vercel.app/playground  
**Relayer:** https://qms-gas-station-relayer.onrender.com

This record captures the QMS Testnet flow exercised through the deployed Sponsor Console and Gasless Playground. Transaction hashes and Playground measurements below are the evidence supplied from that test run. Explorer links are provided for independent inspection; this document does not claim an independent contract audit.

## 1. Deployed and source-verified contracts

All six deployed contracts have been reported as **Pass - Verified** on QMSScan. The Code-tab metadata supplied for each contract shows Solidity v0.8.28+commit.7893614a, EVM cancun, optimization enabled, and 200 optimization runs. These settings match the project's Foundry compiler configuration.

| Contract | Address | Verified source |
| --- | --- | --- |
| SponsorRegistry | [0x2d7dd38d2ce2ff1862ec1b62651db84eb4516251](https://testnet.qmsscan.io/address/0x2d7dd38d2ce2ff1862ec1b62651db84eb4516251#code) | contracts/SponsorRegistry.sol |
| SponsorVault | [0x8c2290caf7d833bc507e20a187c2443e07567926](https://testnet.qmsscan.io/address/0x8c2290caf7d833bc507e20a187c2443e07567926#code) | contracts/SponsorVault.sol |
| QuotaGuard | [0x1ac5f38a66cb0854f76c3564679538b71de3a0ff](https://testnet.qmsscan.io/address/0x1ac5f38a66cb0854f76c3564679538b71de3a0ff#code) | contracts/QuotaGuard.sol |
| SessionManager | [0x974afdc4808fb75c2935e703b0243b69f0191568](https://testnet.qmsscan.io/address/0x974afdc4808fb75c2935e703b0243b69f0191568#code) | contracts/SessionManager.sol |
| QMSForwarder | [0x42d840abd5960138bd96bfece9f61ec91e6d0e6f](https://testnet.qmsscan.io/address/0x42d840abd5960138bd96bfece9f61ec91e6d0e6f#code) | contracts/QMSForwarder.sol |
| GaslessCounter (example recipient) | [0x998ca28a476c30acbf712a8efd7b2930630fe6cd](https://testnet.qmsscan.io/address/0x998ca28a476c30acbf712a8efd7b2930630fe6cd#code) | contracts/examples/GaslessCounter.sol |

### Verification settings

| Setting | QMSScan Code-tab metadata |
| --- | --- |
| Compiler | v0.8.28+commit.7893614a |
| EVM version | cancun |
| Optimization | Enabled |
| Optimization runs | 200 |

Verification timestamps recorded on Dec 12, 2026: SponsorRegistry 11:52:52; SponsorVault 11:53:39; QuotaGuard 11:57:35; QMSForwarder 12:10:08; SessionManager 12:43:34. GaslessCounter was also confirmed as verified.

Source verification establishes that the submitted source corresponds to the deployed bytecode under the selected compiler settings. It is not an independent security audit.

## 2. Sponsor setup transactions

| Action | Transaction |
| --- | --- |
| Register application | [0x32d48b712e7fd045dfe9047b675185334c4449f4889bf73df07ad66de11823e7](https://testnet.qmsscan.io/tx/0x32d48b712e7fd045dfe9047b675185334c4449f4889bf73df07ad66de11823e7) |
| Activate sponsorship | [0x2764db42854b5f4dbcf506937d500155183fdf09cc6d9327909fe637850f2355](https://testnet.qmsscan.io/tx/0x2764db42854b5f4dbcf506937d500155183fdf09cc6d9327909fe637850f2355) |
| Authorize relayer | [0xc0e67825ac2aa5574686177b2786615e929d20d3a73eafe7e43be9271de492c5](https://testnet.qmsscan.io/tx/0xc0e67825ac2aa5574686177b2786615e929d20d3a73eafe7e43be9271de492c5) |
| Authorize GaslessCounter.increment() | [0x37acdf5d8e4abeb0fd008b5a072f133166292a99c6ef080062f604115628d1bc](https://testnet.qmsscan.io/tx/0x37acdf5d8e4abeb0fd008b5a072f133166292a99c6ef080062f604115628d1bc) |
| Deposit 3 QMS into Sponsor Vault | [0x58909568eb8d8c4a0efab2df3df76957050652b1d0fc75ad7f5c6bb6ca505c6a](https://testnet.qmsscan.io/tx/0x58909568eb8d8c4a0efab2df3df76957050652b1d0fc75ad7f5c6bb6ca505c6a) |
| Update application policy | [0xcab9eb30990d526856d709335c00bd9b0de00de43d7e64dea6af0a087cb05bdd](https://testnet.qmsscan.io/tx/0xcab9eb30990d526856d709335c00bd9b0de00de43d7e64dea6af0a087cb05bdd) |

## 3. Sponsored execution evidence

The Playground reported the following finalized sponsored transaction:

- Transaction: [0x4d2395f7dbce9cb838809a2c85d7dba9b7c1d99199558050f7bd68ea4bde798a](https://testnet.qmsscan.io/tx/0x4d2395f7dbce9cb838809a2c85d7dba9b7c1d99199558050f7bd68ea4bde798a)
- Application: App #1
- Original user: 0x26f1...0677
- Relayer: 0x2DB5...fD54
- Recipient: GaslessCounter (0x998c...e6cd)
- Playground status: FINALIZED
- Gas paid by relayer: 0.0000187602 QMS
- Reimbursed from vault: 0.0000231127 QMS
- Quota consumed: 1 transaction, 37,952 gas units

The Playground history also displayed another finalized transaction, with hash beginning 0x49034cd1.

## 4. Quota-exhaustion test

After the application policy was updated (transaction linked above), the Controlled quota exhaustion action was run in the Gasless Playground.

The Playground returned:

~~~text
#1 REJECTED: onchain quota exhausted. The sponsor cap held.
~~~

This is the observed application-level result for the exhaustion test: the attempted request was rejected because the on-chain quota was exhausted. A rejected request does not necessarily produce a transaction hash, because it may be stopped before submission.

## 5. What this test demonstrates

The test run provides evidence for the following MVP behaviors on QMS Testnet:

1. A sponsor application can be registered and activated.
2. The relayer can be authorized for the application.
3. A specific recipient function can be allowed for sponsorship.
4. The sponsor can fund the application vault.
5. A user can authorize a restricted session.
6. A permitted call can be relayed and finalized while the relayer pays network gas.
7. The Playground reports reimbursement from the Sponsor Vault.
8. An attempted request after quota exhaustion is rejected with the on-chain quota error.
9. All six deployed contracts have source verification records on QMSScan.

## 6. Scope and limitations

- This is a testnet validation record, not a mainnet readiness claim.
- The figures above are Playground-reported values from the captured run; they have not been independently reconciled against contract storage in this document.
- The quota-exhaustion rejection is recorded from the Playground response. No transaction hash was supplied for that rejected attempt.
- Source verification is not an independent audit. See [Pre-Audit Security Review](./pre-audit-review.md).
- The current execution mode is ERC-2771 trusted-forwarder based. ERC-4337 and EIP-7702 support are planned, not implemented.

## 7. Useful links

- [QMS Gas Station](https://qmsgas.vercel.app/)
- [Gasless Playground](https://qmsgas.vercel.app/playground)
- [Sponsor Console](https://qmsgas.vercel.app/sponsor)
- [Developer Portal](https://qmsgas.vercel.app/developers)
- [GitHub repository](https://github.com/fishacrypt/gas_station)
- [QMS Testnet explorer](https://testnet.qmsscan.io/)
