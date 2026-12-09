import { encodeAbiParameters, keccak256, type Address, type Hex } from 'viem'

export const FORWARDER_DOMAIN_NAME = 'QMSForwarder'
export const SESSION_DOMAIN_NAME = 'QMSSessionManager'
export const EIP712_VERSION = '1'

export function forwarderDomain(chainId: number, verifyingContract: Address) {
  return { name: FORWARDER_DOMAIN_NAME, version: EIP712_VERSION, chainId, verifyingContract } as const
}

export function sessionDomain(chainId: number, verifyingContract: Address) {
  return { name: SESSION_DOMAIN_NAME, version: EIP712_VERSION, chainId, verifyingContract } as const
}

/** Field order must match QMSForwarder.FORWARD_REQUEST_TYPEHASH exactly. */
export const forwardRequestTypes = {
  ForwardRequest: [
    { name: 'appId', type: 'uint256' },
    { name: 'from', type: 'address' },
    { name: 'to', type: 'address' },
    { name: 'value', type: 'uint256' },
    { name: 'gas', type: 'uint256' },
    { name: 'maxFeePerGas', type: 'uint256' },
    { name: 'nonce', type: 'uint256' },
    { name: 'deadline', type: 'uint48' },
    { name: 'data', type: 'bytes' },
  ],
} as const

/** Field order must match SessionManager.SESSION_AUTHORIZATION_TYPEHASH exactly. */
export const sessionAuthorizationTypes = {
  SessionAuthorization: [
    { name: 'user', type: 'address' },
    { name: 'sessionKey', type: 'address' },
    { name: 'appId', type: 'uint256' },
    { name: 'permissionsHash', type: 'bytes32' },
    { name: 'expiry', type: 'uint64' },
    { name: 'maxCalls', type: 'uint32' },
    { name: 'salt', type: 'uint256' },
  ],
} as const

/** Field order must match SessionManager.REVOKE_SESSION_TYPEHASH exactly. */
export const revokeSessionTypes = {
  RevokeSession: [
    { name: 'user', type: 'address' },
    { name: 'sessionKey', type: 'address' },
    { name: 'nonce', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
  ],
} as const

export interface ForwardRequest {
  appId: bigint
  from: Address
  to: Address
  value: bigint
  gas: bigint
  maxFeePerGas: bigint
  nonce: bigint
  deadline: bigint
  data: Hex
}

export interface SessionAuthorization {
  user: Address
  sessionKey: Address
  appId: bigint
  permissionsHash: Hex
  expiry: bigint
  maxCalls: number
  salt: bigint
}

/** permissionsHash = keccak256(abi.encode(address[] targets, bytes4[] selectors)); matches SessionManager. */
export function hashPermissions(targets: readonly Address[], selectors: readonly Hex[]): Hex {
  return keccak256(
    encodeAbiParameters([{ type: 'address[]' }, { type: 'bytes4[]' }], [[...targets], [...selectors]]),
  )
}

/** Contract-call/typed-data shape of a ForwardRequest (uint48 deadline is a number in viem's ABI types). */
export function toForwarderStruct(r: ForwardRequest) {
  return { ...r, deadline: Number(r.deadline) }
}
