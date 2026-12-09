import type { Address, Hex } from 'viem'
import type { ForwardRequest } from './eip712'

/**
 * Relay lifecycle. REJECTED means the relayer refused the request before anything went onchain.
 * EXECUTION_FAILED means a transaction was mined and reverted, or the sponsored inner call failed.
 */
export const RELAY_STATUSES = [
  'RECEIVED',
  'VALIDATING',
  'SIMULATING',
  'SUBMITTED',
  'INCLUDED',
  'FINALIZED',
  'REJECTED',
  'EXECUTION_FAILED',
] as const
export type RelayStatus = (typeof RELAY_STATUSES)[number]

export const TERMINAL_RELAY_STATUSES: readonly RelayStatus[] = ['FINALIZED', 'REJECTED', 'EXECUTION_FAILED']

export function isTerminalRelayStatus(status: RelayStatus): boolean {
  return TERMINAL_RELAY_STATUSES.includes(status)
}

export const ERROR_CODES = {
  BAD_REQUEST: 'Malformed request body or parameters.',
  WRONG_CHAIN: 'The request targets a different chain than the relayer.',
  CALLDATA_TOO_LARGE: 'Calldata exceeds the relayer limit.',
  GAS_LIMIT_EXCEEDED: 'Signed gas exceeds the application policy or the relayer limit.',
  FEE_TOO_LOW: 'The signed maxFeePerGas is below the current network gas price.',
  FEE_CAP_EXCEEDED: 'The signed maxFeePerGas exceeds the application policy.',
  REQUEST_EXPIRED: 'The request deadline has passed.',
  APP_INACTIVE: 'The application is not active (paused, expired or unknown).',
  RELAYER_NOT_AUTHORIZED: 'This relayer is not authorized for the application.',
  CALL_NOT_ALLOWED: 'Target contract or function selector is not allowed by the application.',
  INVALID_NONCE: 'The request nonce does not match the user nonce onchain.',
  INVALID_SIGNATURE: 'The signature is invalid or the session does not permit this call.',
  QUOTA_EXCEEDED: 'An onchain sponsorship quota would be exceeded.',
  INSUFFICIENT_SPONSOR_FUNDS: 'The application sponsor vault cannot cover this request.',
  SIMULATION_FAILED: 'Simulation reverted. Nothing was submitted.',
  RELAYER_UNDERFUNDED: 'The relayer wallet balance is too low to submit.',
  RPC_UNAVAILABLE: 'The chain RPC is unavailable. Try again shortly.',
  RATE_LIMITED: 'Too many requests.',
  NOT_FOUND: 'Resource not found.',
  IDEMPOTENCY_CONFLICT: 'This idempotency key was already used with a different request.',
  INTERNAL: 'Unexpected relayer error.',
} as const
export type ErrorCode = keyof typeof ERROR_CODES

export interface ApiErrorBody {
  error: { code: ErrorCode; message: string; details?: string }
}

/** JSON-safe representation of a ForwardRequest (bigints as decimal strings). */
export interface ForwardRequestJson {
  appId: string
  from: Address
  to: Address
  value: string
  gas: string
  maxFeePerGas: string
  nonce: string
  deadline: string
  data: Hex
}

export function requestToJson(r: ForwardRequest): ForwardRequestJson {
  return {
    appId: r.appId.toString(),
    from: r.from,
    to: r.to,
    value: r.value.toString(),
    gas: r.gas.toString(),
    maxFeePerGas: r.maxFeePerGas.toString(),
    nonce: r.nonce.toString(),
    deadline: r.deadline.toString(),
    data: r.data,
  }
}

export function requestFromJson(j: ForwardRequestJson): ForwardRequest {
  return {
    appId: BigInt(j.appId),
    from: j.from,
    to: j.to,
    value: BigInt(j.value),
    gas: BigInt(j.gas),
    maxFeePerGas: BigInt(j.maxFeePerGas),
    nonce: BigInt(j.nonce),
    deadline: BigInt(j.deadline),
    data: j.data,
  }
}

export interface RelayRecord {
  id: string
  status: RelayStatus
  appId: string
  user: Address
  recipient: Address
  selector: Hex
  txHash: Hex | null
  /** Set when status is REJECTED (never touched the chain). */
  rejectionCode: ErrorCode | null
  rejectionMessage: string | null
  /** Set when status is EXECUTION_FAILED. */
  failureKind: 'TX_REVERTED' | 'INNER_CALL_FAILED' | null
  failureMessage: string | null
  blockNumber: string | null
  confirmations: number
  /** Quota charged: gas units equal the signed gas limit, one tx for app and user. */
  quotaGasUnits: string
  /** Reserved against the vault before execution (wei). */
  reservedWei: string | null
  /** Reimbursement credited by the contract (upper-bounded estimate, wei). */
  reimbursedWei: string | null
  /** Receipt gasUsed * effectiveGasPrice paid by the relayer (wei). */
  relayerCostWei: string | null
  /** relayerCost - reimbursed. Positive means the relayer was under-reimbursed. */
  reconciliationDeltaWei: string | null
  gasUsed: string | null
  relayer: Address | null
  createdAt: number
  updatedAt: number
}

export interface HealthResponse {
  status: 'ok' | 'degraded'
  chainId: number
  rpc: { connected: boolean; blockNumber: string | null; latencyMs: number | null }
  relayer: { address: Address; balanceWei: string; creditsWei: string; lowBalance: boolean; pendingNonce: number | null }
  database: { ok: boolean }
  contracts: Record<string, Address>
  time: number
}

export interface QuotaResponse {
  appId: string
  user: Address | null
  day: string
  /** Remaining for the current UTC day. */
  remaining: { appTx: string; userTx: string; gasUnits: string; reimbursementWei: string }
}

export interface UnsignedTransaction {
  chainId: number
  to: Address
  data: Hex
  value: string
}

export interface PrepareTxResponse {
  transaction: UnsignedTransaction
  /** True when an eth_call simulation from `from` succeeded; false/undefined when no `from` was provided. */
  simulated: boolean
  note?: string
}
