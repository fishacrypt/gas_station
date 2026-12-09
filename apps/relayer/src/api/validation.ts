import { isAddress, isHex, type Address, type Hex } from 'viem'
import type { ForwardRequestJson, RelayStatus } from '@qms/shared'
import type { SessionRegistration } from '../services/sessions'
import { ApiError } from './http'

function obj(v: unknown, what: string): Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new ApiError(400, 'BAD_REQUEST', `${what} must be an object`)
  return v as Record<string, unknown>
}

function uintString(o: Record<string, unknown>, key: string): string {
  const v = o[key]
  const s = typeof v === 'number' ? String(v) : v
  if (typeof s !== 'string' || !/^\d{1,78}$/.test(s)) {
    throw new ApiError(400, 'BAD_REQUEST', `${key} must be an unsigned integer string`)
  }
  return s
}

function addr(o: Record<string, unknown>, key: string): Address {
  const v = o[key]
  if (typeof v !== 'string' || !isAddress(v)) throw new ApiError(400, 'BAD_REQUEST', `${key} must be an address`)
  return v
}

function hex(o: Record<string, unknown>, key: string, bytes?: number): Hex {
  const v = o[key]
  if (typeof v !== 'string' || !isHex(v) || v.length % 2 !== 0 || (bytes !== undefined && v.length !== 2 + bytes * 2)) {
    throw new ApiError(400, 'BAD_REQUEST', `${key} must be a hex string${bytes ? ` of ${bytes} bytes` : ''}`)
  }
  return v
}

export function parseRelayBody(raw: unknown): {
  request: ForwardRequestJson
  signature: Hex
  idempotencyKey?: string
} {
  const body = obj(raw, 'body')
  const r = obj(body.request, 'request')
  const key = body.idempotencyKey
  if (key !== undefined && (typeof key !== 'string' || key.length < 8 || key.length > 128)) {
    throw new ApiError(400, 'BAD_REQUEST', 'idempotencyKey must be 8-128 characters')
  }
  return {
    request: {
      appId: uintString(r, 'appId'),
      from: addr(r, 'from'),
      to: addr(r, 'to'),
      value: uintString(r, 'value'),
      gas: uintString(r, 'gas'),
      maxFeePerGas: uintString(r, 'maxFeePerGas'),
      nonce: uintString(r, 'nonce'),
      deadline: uintString(r, 'deadline'),
      data: hex(r, 'data'),
    },
    signature: hex(body, 'signature'),
    idempotencyKey: key,
  }
}

export function parseSessionBody(raw: unknown): {
  authorization: SessionRegistration
  targets: Address[]
  selectors: Hex[]
  signature: Hex
} {
  const body = obj(raw, 'body')
  const a = obj(body.authorization, 'authorization')
  const targetsRaw = body.targets
  const selectorsRaw = body.selectors
  if (!Array.isArray(targetsRaw) || !Array.isArray(selectorsRaw) || targetsRaw.length !== selectorsRaw.length ||
    targetsRaw.length === 0 || targetsRaw.length > 32) {
    throw new ApiError(400, 'BAD_REQUEST', 'targets and selectors must be equal-length arrays of 1-32 entries')
  }
  const targets = targetsRaw.map((t) => {
    if (typeof t !== 'string' || !isAddress(t)) throw new ApiError(400, 'BAD_REQUEST', 'targets must be addresses')
    return t
  })
  const selectors = selectorsRaw.map((s) => {
    if (typeof s !== 'string' || !isHex(s) || s.length !== 10) throw new ApiError(400, 'BAD_REQUEST', 'selectors must be 4-byte hex')
    return s
  })
  const maxCalls = Number(uintString(a, 'maxCalls'))
  if (!Number.isSafeInteger(maxCalls) || maxCalls > 0xffffffff) throw new ApiError(400, 'BAD_REQUEST', 'maxCalls out of range')
  return {
    authorization: {
      user: addr(a, 'user'),
      sessionKey: addr(a, 'sessionKey'),
      appId: BigInt(uintString(a, 'appId')),
      permissionsHash: hex(a, 'permissionsHash', 32),
      expiry: BigInt(uintString(a, 'expiry')),
      maxCalls,
      salt: BigInt(uintString(a, 'salt')),
    },
    targets,
    selectors,
    signature: hex(body, 'signature'),
  }
}

export function parseRevokeBody(raw: unknown): { deadline: bigint; signature: Hex } {
  const body = obj(raw, 'body')
  return { deadline: BigInt(uintString(body, 'deadline')), signature: hex(body, 'signature') }
}

/** Coarse bucket so clients never mistake "accepted by the API" for "executed". */
export function classifyStatus(status: RelayStatus): 'pending' | 'success' | 'rejected' | 'failed' {
  if (status === 'FINALIZED' || status === 'INCLUDED') return status === 'FINALIZED' ? 'success' : 'pending'
  if (status === 'REJECTED') return 'rejected'
  if (status === 'EXECUTION_FAILED') return 'failed'
  return 'pending'
}
