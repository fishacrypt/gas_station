import { isAddress, isHex, type Address, type Hex } from 'viem'
import { QMS_TESTNET_CHAIN_ID, QMS_TESTNET_EXPLORER_URL } from '@qms/shared'

export interface RelayerConfig {
  port: number
  rpcUrl: string
  chainId: number
  explorerUrl: string
  relayerPrivateKey: Hex
  addresses: {
    registry: Address
    vault: Address
    forwarder: Address
    quotaGuard: Address
    sessionManager: Address
  }
  databasePath: string
  corsOrigins: string[]
  trustProxyHeaders: boolean
  maxCalldataBytes: number
  maxBodyBytes: number
  maxGasPerRequest: bigint
  rateLimitPerMinute: number
  minRelayerBalanceWei: bigint
  finalityConfirmations: number
  monitorIntervalMs: number
  /** Extra gas added on top of the estimate for the relayer transaction. Basis points. */
  gasBufferBps: number
}

const REQUIRED = [
  'QMS_RPC_URL',
  'RELAYER_PRIVATE_KEY',
  'SPONSOR_REGISTRY_ADDRESS',
  'SPONSOR_VAULT_ADDRESS',
  'QMS_FORWARDER_ADDRESS',
  'QUOTA_GUARD_ADDRESS',
  'SESSION_MANAGER_ADDRESS',
] as const

function intEnv(env: NodeJS.ProcessEnv, name: string, fallback: number, problems: string[]): number {
  const raw = env[name]
  if (raw === undefined || raw === '') return fallback
  const n = Number(raw)
  if (!Number.isInteger(n) || n < 0) {
    problems.push(`${name} must be a non-negative integer`)
    return fallback
  }
  return n
}

function addressEnv(env: NodeJS.ProcessEnv, name: string, problems: string[]): Address {
  const raw = env[name] ?? ''
  if (!isAddress(raw)) {
    problems.push(`${name} must be a valid 0x address`)
    return '0x0000000000000000000000000000000000000000'
  }
  return raw
}

/** Validates all required configuration at startup. Throws one error listing every problem (never values). */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): RelayerConfig {
  const problems: string[] = []
  for (const name of REQUIRED) {
    if (!env[name]) problems.push(`${name} is required`)
  }
  const key = env.RELAYER_PRIVATE_KEY ?? ''
  if (key && !(isHex(key) && key.length === 66)) {
    problems.push('RELAYER_PRIVATE_KEY must be a 0x-prefixed 32-byte hex string')
  }
  const rpcUrl = env.QMS_RPC_URL ?? ''
  if (rpcUrl && !/^https?:\/\//.test(rpcUrl)) problems.push('QMS_RPC_URL must start with http:// or https://')

  const config: RelayerConfig = {
    port: intEnv(env, 'PORT', 8787, problems),
    rpcUrl,
    chainId: intEnv(env, 'QMS_CHAIN_ID', QMS_TESTNET_CHAIN_ID, problems),
    explorerUrl: env.QMS_EXPLORER_URL || QMS_TESTNET_EXPLORER_URL,
    relayerPrivateKey: key as Hex,
    addresses: {
      registry: addressEnv(env, 'SPONSOR_REGISTRY_ADDRESS', problems),
      vault: addressEnv(env, 'SPONSOR_VAULT_ADDRESS', problems),
      forwarder: addressEnv(env, 'QMS_FORWARDER_ADDRESS', problems),
      quotaGuard: addressEnv(env, 'QUOTA_GUARD_ADDRESS', problems),
      sessionManager: addressEnv(env, 'SESSION_MANAGER_ADDRESS', problems),
    },
    databasePath: (env.DATABASE_URL || './data/relayer.db').replace(/^(file|sqlite):(\/\/)?/, ''),
    corsOrigins: (env.CORS_ORIGINS ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    trustProxyHeaders: env.TRUST_PROXY_HEADERS === 'true',
    maxCalldataBytes: intEnv(env, 'MAX_CALLDATA_BYTES', 4096, problems),
    maxBodyBytes: intEnv(env, 'MAX_BODY_BYTES', 32768, problems),
    maxGasPerRequest: BigInt(intEnv(env, 'MAX_GAS_PER_REQUEST', 1_500_000, problems)),
    rateLimitPerMinute: intEnv(env, 'RATE_LIMIT_PER_MINUTE', 60, problems),
    minRelayerBalanceWei: BigInt(env.MIN_RELAYER_BALANCE_WEI || '500000000000000000'),
    finalityConfirmations: intEnv(env, 'FINALITY_CONFIRMATIONS', 12, problems),
    monitorIntervalMs: intEnv(env, 'MONITOR_INTERVAL_MS', 3000, problems),
    gasBufferBps: intEnv(env, 'GAS_BUFFER_BPS', 2000, problems),
  }
  if (problems.length > 0) {
    throw new Error(`Invalid relayer configuration:\n - ${problems.join('\n - ')}`)
  }
  return config
}
