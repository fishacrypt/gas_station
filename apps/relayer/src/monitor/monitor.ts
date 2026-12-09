import { parseEventLogs, type Hex, type TransactionReceipt } from 'viem'
import { qmsForwarderAbi } from '@qms/abi'
import { requestFromJson, type ForwardRequestJson } from '@qms/shared'
import type { RelayerConfig } from '../config'
import type { RelayDb } from '../db'
import type { Clients } from '../rpc'

export interface MonitorState {
  lastTickAt: number | null
  lastError: string | null
  relayerBalanceWei: bigint | null
  lowBalance: boolean
}

/**
 * Tracks submitted transactions to a verdict:
 *  - receipt status "reverted"           -> EXECUTION_FAILED (TX_REVERTED), nothing reimbursed
 *  - ExecutedRequest.success == false    -> EXECUTION_FAILED (INNER_CALL_FAILED), reimbursed, quota consumed
 *  - ExecutedRequest.success == true     -> INCLUDED, then FINALIZED after N confirmations
 * It also reconciles what the relayer paid (receipt) against what the vault credited (event).
 */
export class Monitor {
  readonly state: MonitorState = { lastTickAt: null, lastError: null, relayerBalanceWei: null, lowBalance: false }
  private timer: ReturnType<typeof setInterval> | null = null
  private running = false

  constructor(
    private readonly cfg: RelayerConfig,
    private readonly clients: Clients,
    private readonly db: RelayDb,
  ) {}

  start(): void {
    this.timer = setInterval(() => void this.tick(), this.cfg.monitorIntervalMs)
    void this.tick()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
  }

  async tick(): Promise<void> {
    if (this.running) return
    this.running = true
    try {
      const { publicClient, account } = this.clients
      const [head, balance] = await Promise.all([
        publicClient.getBlockNumber(),
        publicClient.getBalance({ address: account.address }),
      ])
      this.state.relayerBalanceWei = balance
      const low = balance < this.cfg.minRelayerBalanceWei
      if (low && !this.state.lowBalance) console.warn(`[monitor] relayer balance below threshold (${balance} wei)`)
      this.state.lowBalance = low

      for (const row of this.db.openRows()) {
        await this.reconcile(row.id, row.tx_hash as Hex, row.request_json, head)
      }
      this.state.lastError = null
    } catch (err) {
      this.state.lastError = err instanceof Error ? err.message : String(err)
    } finally {
      this.state.lastTickAt = Date.now()
      this.running = false
    }
  }

  private async reconcile(id: string, txHash: Hex, requestJson: string, head: bigint): Promise<void> {
    const receipt = await this.clients.publicClient
      .getTransactionReceipt({ hash: txHash })
      .catch(() => null)
    const row = this.db.getRow(id)
    if (!row) return
    if (!receipt) {
      // A previously included transaction vanished (reorg): wait for it to be re-mined.
      if (row.status === 'INCLUDED') this.db.update(id, { status: 'SUBMITTED', confirmations: 0, block_number: null })
      return
    }
    const confirmations = Number(head - receipt.blockNumber) + 1
    const cost = receipt.gasUsed * receipt.effectiveGasPrice

    if (receipt.status === 'reverted') {
      this.db.update(id, {
        status: 'EXECUTION_FAILED',
        failure_kind: 'TX_REVERTED',
        failure_message: 'The relayer transaction reverted onchain. No quota was consumed and nothing was reimbursed.',
        block_number: receipt.blockNumber.toString(),
        confirmations,
        gas_used: receipt.gasUsed.toString(),
        relayer_cost_wei: cost.toString(),
        reimbursed_wei: '0',
        delta_wei: cost.toString(),
      })
      return
    }

    const executed = this.findExecuted(receipt, requestJson)
    if (!executed) {
      this.db.update(id, {
        status: 'EXECUTION_FAILED',
        failure_kind: 'TX_REVERTED',
        failure_message: 'Transaction succeeded but no ExecutedRequest event was emitted by the forwarder.',
        block_number: receipt.blockNumber.toString(),
        confirmations,
      })
      return
    }

    const base = {
      block_number: receipt.blockNumber.toString(),
      confirmations,
      gas_used: receipt.gasUsed.toString(),
      relayer_cost_wei: cost.toString(),
      reimbursed_wei: executed.actualCost.toString(),
      delta_wei: (cost - executed.actualCost).toString(),
    }
    if (!executed.success) {
      this.db.update(id, {
        ...base,
        status: 'EXECUTION_FAILED',
        failure_kind: 'INNER_CALL_FAILED',
        failure_message:
          'The sponsored call reverted inside the recipient contract. The relayer was reimbursed and quota was consumed.',
      })
      return
    }
    const finalized = confirmations >= this.cfg.finalityConfirmations
    this.db.update(id, { ...base, status: finalized ? 'FINALIZED' : 'INCLUDED' })
  }

  private findExecuted(receipt: TransactionReceipt, requestJson: string) {
    const req = requestFromJson(JSON.parse(requestJson) as ForwardRequestJson)
    const logs = parseEventLogs({ abi: qmsForwarderAbi, eventName: 'ExecutedRequest', logs: receipt.logs })
    for (const log of logs) {
      if (log.address.toLowerCase() !== this.cfg.addresses.forwarder.toLowerCase()) continue
      const a = log.args
      if (a.appId === req.appId && a.from.toLowerCase() === req.from.toLowerCase() && a.nonce === req.nonce) {
        return { success: a.success, gasUsed: a.gasUsed, actualCost: a.actualCost }
      }
    }
    return null
  }
}
