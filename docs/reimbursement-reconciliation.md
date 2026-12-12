# Reimbursement Formula and Receipt Reconciliation

**Network:** QMS Testnet (chain ID 19480)  
**Status:** Receipt reconciliation is implemented in the relayer; empirical calibration remains in progress.

## 1. Two different costs

QMS Gas records two different values for every mined sponsored transaction:

1. **On-chain reimbursement** — the amount credited to the relayer by `SponsorVault`, emitted as `ExecutedRequest.actualCost`.
2. **Actual relayer transaction fee** — the network fee charged for the outer `QMSForwarder.execute` transaction, calculated from its receipt.

They are not identical measurements.

### On-chain reimbursement formula

The forwarder currently uses:

```text
effectivePrice = min(tx.gasprice, request.maxFeePerGas)
reimbursedWei = forwarderMeasuredGasUsed × effectivePrice
```

The forwarder measures gas around the inner recipient `CALL`, then adds the fixed `GAS_OVERHEAD` (currently 200,000 gas) and caps the result at:

```text
request.gas + GAS_OVERHEAD
```

The sponsor vault first reserves:

```text
reservedWei = (request.gas + GAS_OVERHEAD) × request.maxFeePerGas
```

It then settles only the calculated reimbursement and releases the unused reservation. The quota guard similarly refunds the unused reserved spend.

**Important:** the on-chain figure is an estimate. The EVM transaction receipt does not exist yet when the forwarder settles the vault inside that same transaction. The forwarder therefore cannot directly use the final receipt's `gasUsed` value in that execution.

## 2. Receipt-level actual cost

After mining, the relayer monitor reads the transaction receipt and calculates:

```text
actualReceiptCostWei = receipt.gasUsed × receipt.effectiveGasPrice
deltaWei = actualReceiptCostWei - reimbursedWei
```

Interpretation:

- Positive delta: the relayer paid more than it was reimbursed.
- Negative delta: the vault reimbursed more than the relayer's receipt fee.
- Zero delta: reimbursement exactly matched the receipt fee.

This is already implemented in `apps/relayer/src/monitor/monitor.ts`. It persists `gas_used`, `relayer_cost_wei`, `reimbursed_wei`, and `delta_wei` in the relay database. The relay API exposes the per-request values, and `/api/stats?appId=1` aggregates receipt cost and reimbursements.

The monitor also distinguishes a transaction that reverted at the outer transaction level (no vault reimbursement) from a successful outer transaction whose inner recipient call returned failure (quota consumed and reimbursement still charged).

## 3. First captured sample

The Playground showed this finalized transaction:

[QMS Testnet transaction](https://testnet.qmsscan.io/tx/0x4d2395f7dbce9cb838809a2c85d7dba9b7c1d99199558050f7bd68ea4bde798a)

| Metric | Playground-reported value |
| --- | ---: |
| Explorer receipt gas used | 170,548 |
| Explorer effective gas price | 0.000000000110000015 QMS |
| Explorer transaction fee | 0.00001876028255822 QMS |
| Playground-reported vault reimbursement | 0.0000231127 QMS |
| Delta (receipt fee − reimbursement) | −0.00000435241744178 QMS |
| Reimbursement above receipt fee | ~23.2% |

This is one sample. It is not enough to safely change the deployed contract's fixed overhead. The 37,952 gas figure shown in the Playground is labelled quota consumed; it must not be assumed to be the outer transaction receipt's `gasUsed`.

The transaction explorer screenshot supplied during reconciliation shows status Success/Finalized, block 101232, receipt gas used 170,548, effective gas price 0.000000000110000015 QMS, and transaction fee 0.00001876028255822 QMS. The reimbursement value remains the Playground-reported 0.0000231127 QMS; the raw `ExecutedRequest.actualCost` event value has not yet been independently extracted. The delta above is therefore a comparison of an explorer-observed receipt fee with a Playground-reported reimbursement, not yet a fully event-verified reconciliation.

## 4. Calibration procedure

Use the relayer's receipt-backed records rather than manually comparing unrelated transactions.

For each finalized sponsored transaction, collect:

- Transaction hash and block number.
- Receipt `gasUsed` and `effectiveGasPrice`.
- Receipt cost in wei.
- `ExecutedRequest.gasUsed` and `ExecutedRequest.actualCost`.
- Sponsor reservation and released amount.
- Recipient, function selector, signed gas limit, calldata byte length, and whether quota storage was cold or warm.
- Delta in wei and delta percentage.

Collect at least 30 successful transactions across several request types before proposing a new constant. Include first-call/cold quota slots, repeat/warm calls, different calldata sizes, and recipients with different execution costs. Exclude reverted outer transactions from reimbursement calibration; report inner-call failures separately because those are still charged by the current design.

For the sample set, calculate:

```text
aggregateDelta = sum(actualReceiptCostWei) - sum(reimbursedWei)
coverageRatio = sum(reimbursedWei) / sum(actualReceiptCostWei)
perTxDeltaPct = (reimbursedWei - actualReceiptCostWei) / actualReceiptCostWei × 100
```

Also inspect the maximum and percentile distribution of per-transaction deltas. Aggregate averages alone can hide under-reimbursed transaction classes.

## 5. Decision rule

Do not tune `GAS_OVERHEAD` from a single transaction.

- If reimbursement consistently exceeds receipt cost, lower the overhead only after confirming the lower bound still covers measured worst-case execution classes and the sponsor policy caps remain effective.
- If reimbursement is consistently below receipt cost, decide whether the sponsor should reimburse the full outer transaction fee or only a defined execution component. If full reimbursement is the goal, a calibrated estimate must account for intrinsic transaction gas and calldata costs as well as forwarder execution.
- Preserve the existing reservation ceiling and on-chain daily reimbursement cap.
- Add Foundry regression tests for any changed overhead and run the full unit, fuzz, and invariant suite.
- Deploy a new forwarder only through an explicit migration plan: the existing deployed forwarder has a fixed constant and cannot be changed in place.

## 6. Operational queries

Fetch all recent relays for App #1:

```bash
curl "https://qms-gas-station-relayer.onrender.com/api/relay?appId=1&limit=200"
```

Fetch aggregate totals:

```bash
curl "https://qms-gas-station-relayer.onrender.com/api/stats?appId=1"
```

For a specific relay record, use its relay UUID:

```bash
curl "https://qms-gas-station-relayer.onrender.com/api/relay/<relay-id>"
```

The aggregate API reports wei strings. Convert to QMS by dividing by `10^18`; do not use floating-point arithmetic for exact accounting.

## 7. Current conclusion

The code already records receipt cost versus vault reimbursement. The immediate task is to export and analyze a representative sample from the running relayer database. No Solidity reimbursement constant or deployed contract should be changed until that sample demonstrates a repeatable bias and a safe replacement value.

This is a calibration procedure, not an audit or a claim that reimbursement is currently optimal.
