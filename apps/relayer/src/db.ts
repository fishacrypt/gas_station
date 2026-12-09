import { Database } from 'bun:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import type { Address, Hex } from 'viem'
import type { ErrorCode, RelayRecord, RelayStatus } from '@qms/shared'

interface Row {
  id: string
  idempotency_key: string
  request_hash: string
  status: RelayStatus
  app_id: string
  user_addr: Address
  recipient: Address
  selector: Hex
  request_json: string
  signature: Hex
  tx_hash: Hex | null
  relayer_nonce: number | null
  rejection_code: ErrorCode | null
  rejection_message: string | null
  failure_kind: 'TX_REVERTED' | 'INNER_CALL_FAILED' | null
  failure_message: string | null
  block_number: string | null
  confirmations: number
  quota_gas: string
  reserved_wei: string | null
  reimbursed_wei: string | null
  relayer_cost_wei: string | null
  delta_wei: string | null
  gas_used: string | null
  relayer_addr: Address | null
  created_at: number
  updated_at: number
}

export type RelayPatch = Partial<Omit<Row, 'id' | 'idempotency_key' | 'created_at'>>

export interface NewRelay {
  id: string
  idempotencyKey: string
  requestHash: string
  appId: string
  user: Address
  recipient: Address
  selector: Hex
  requestJson: string
  signature: Hex
  quotaGas: string
}

export interface AppStats {
  total: number
  byStatus: Partial<Record<RelayStatus, number>>
  /** Sum over INCLUDED/FINALIZED/EXECUTION_FAILED(on-chain) relays. */
  reservedWei: string
  reimbursedWei: string
  relayerCostWei: string
  quotaGasUnits: string
}

export class RelayDb {
  private readonly db: Database

  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
    this.db = new Database(path, { create: true })
    this.db.exec('PRAGMA journal_mode = WAL')
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS relays (
        id TEXT PRIMARY KEY,
        idempotency_key TEXT NOT NULL UNIQUE,
        request_hash TEXT NOT NULL,
        status TEXT NOT NULL,
        app_id TEXT NOT NULL,
        user_addr TEXT NOT NULL,
        recipient TEXT NOT NULL,
        selector TEXT NOT NULL,
        request_json TEXT NOT NULL,
        signature TEXT NOT NULL,
        tx_hash TEXT,
        relayer_nonce INTEGER,
        rejection_code TEXT,
        rejection_message TEXT,
        failure_kind TEXT,
        failure_message TEXT,
        block_number TEXT,
        confirmations INTEGER NOT NULL DEFAULT 0,
        quota_gas TEXT NOT NULL,
        reserved_wei TEXT,
        reimbursed_wei TEXT,
        relayer_cost_wei TEXT,
        delta_wei TEXT,
        gas_used TEXT,
        relayer_addr TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS relays_app ON relays(app_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS relays_user ON relays(user_addr, created_at DESC);
      CREATE INDEX IF NOT EXISTS relays_status ON relays(status);
    `)
  }

  ping(): boolean {
    try {
      this.db.query<{ ok: number }, []>('SELECT 1 AS ok').get()
      return true
    } catch {
      return false
    }
  }

  insert(r: NewRelay): void {
    const now = Date.now()
    this.db
      .query(
        `INSERT INTO relays (id, idempotency_key, request_hash, status, app_id, user_addr, recipient, selector,
          request_json, signature, quota_gas, created_at, updated_at)
         VALUES (?, ?, ?, 'RECEIVED', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        r.id, r.idempotencyKey, r.requestHash, r.appId, r.user, r.recipient, r.selector,
        r.requestJson, r.signature, r.quotaGas, now, now,
      )
  }

  update(id: string, patch: RelayPatch): void {
    const entries = Object.entries(patch).filter(([, v]) => v !== undefined)
    if (entries.length === 0) return
    const sets = entries.map(([k]) => `${k} = ?`).join(', ')
    const values = entries.map(([, v]) => v)
    this.db.query(`UPDATE relays SET ${sets}, updated_at = ? WHERE id = ?`).run(...values, Date.now(), id)
  }

  getRow(id: string): Row | null {
    return this.db.query<Row, [string]>('SELECT * FROM relays WHERE id = ?').get(id)
  }

  getByIdempotencyKey(key: string): Row | null {
    return this.db.query<Row, [string]>('SELECT * FROM relays WHERE idempotency_key = ?').get(key)
  }

  get(id: string): RelayRecord | null {
    const row = this.getRow(id)
    return row ? toRecord(row) : null
  }

  list(filter: { appId?: string; user?: string; limit: number }): RelayRecord[] {
    const where: string[] = []
    const params: string[] = []
    if (filter.appId) { where.push('app_id = ?'); params.push(filter.appId) }
    if (filter.user) { where.push('lower(user_addr) = ?'); params.push(filter.user.toLowerCase()) }
    const sql = `SELECT * FROM relays ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY created_at DESC LIMIT ?`
    return this.db.query<Row, (string | number)[]>(sql).all(...params, filter.limit).map(toRecord)
  }

  /** Relays that still need receipt or finality tracking. */
  openRows(): Row[] {
    return this.db
      .query<Row, []>("SELECT * FROM relays WHERE status IN ('SUBMITTED','INCLUDED') ORDER BY created_at ASC")
      .all()
  }

  /** Statuses RECEIVED/VALIDATING/SIMULATING left behind by a crash are re-marked as rejected on startup. */
  failInterrupted(): number {
    const r = this.db
      .query(
        `UPDATE relays SET status = 'REJECTED', rejection_code = 'INTERNAL',
         rejection_message = 'Relayer restarted before submission. Nothing was sent onchain.', updated_at = ?
         WHERE status IN ('RECEIVED','VALIDATING','SIMULATING')`,
      )
      .run(Date.now())
    return r.changes
  }

  stats(appId?: string): AppStats {
    const where = appId ? 'WHERE app_id = ?' : ''
    const params = appId ? [appId] : []
    const rows = this.db
      .query<{ status: RelayStatus; n: number }, string[]>(`SELECT status, COUNT(*) AS n FROM relays ${where} GROUP BY status`)
      .all(...params)
    const byStatus: Partial<Record<RelayStatus, number>> = {}
    let total = 0
    for (const r of rows) {
      byStatus[r.status] = r.n
      total += r.n
    }
    const onchain = this.db
      .query<{ reserved_wei: string | null; reimbursed_wei: string | null; relayer_cost_wei: string | null; quota_gas: string }, string[]>(
        `SELECT reserved_wei, reimbursed_wei, relayer_cost_wei, quota_gas FROM relays
         ${where ? where + ' AND' : 'WHERE'} tx_hash IS NOT NULL AND status IN ('INCLUDED','FINALIZED','EXECUTION_FAILED')`,
      )
      .all(...params)
    let reserved = 0n, reimbursed = 0n, cost = 0n, gas = 0n
    for (const r of onchain) {
      reserved += BigInt(r.reserved_wei ?? '0')
      reimbursed += BigInt(r.reimbursed_wei ?? '0')
      cost += BigInt(r.relayer_cost_wei ?? '0')
      if (r.reimbursed_wei !== null) gas += BigInt(r.quota_gas)
    }
    return {
      total,
      byStatus,
      reservedWei: reserved.toString(),
      reimbursedWei: reimbursed.toString(),
      relayerCostWei: cost.toString(),
      quotaGasUnits: gas.toString(),
    }
  }
}

export function toRecord(row: Row): RelayRecord {
  return {
    id: row.id,
    status: row.status,
    appId: row.app_id,
    user: row.user_addr,
    recipient: row.recipient,
    selector: row.selector,
    txHash: row.tx_hash,
    rejectionCode: row.rejection_code,
    rejectionMessage: row.rejection_message,
    failureKind: row.failure_kind,
    failureMessage: row.failure_message,
    blockNumber: row.block_number,
    confirmations: row.confirmations,
    quotaGasUnits: row.quota_gas,
    reservedWei: row.reserved_wei,
    reimbursedWei: row.reimbursed_wei,
    relayerCostWei: row.relayer_cost_wei,
    reconciliationDeltaWei: row.delta_wei,
    gasUsed: row.gas_used,
    relayer: row.relayer_addr,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}
