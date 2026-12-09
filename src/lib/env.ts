import { isAddress, type Address } from 'viem'
import { QMS_TESTNET_CHAIN_ID, QMS_TESTNET_EXPLORER_URL, QMS_TESTNET_RPC_URL } from '@qms/shared'

const env = import.meta.env as Record<string, string | undefined>

function addr(name: string): Address | null {
  const v = env[name]
  return v && isAddress(v) ? v : null
}

export const QMS_CHAIN_ID = Number(env.VITE_QMS_CHAIN_ID || QMS_TESTNET_CHAIN_ID)
export const QMS_RPC_URL = env.VITE_QMS_RPC_URL || QMS_TESTNET_RPC_URL
export const QMS_EXPLORER_URL = env.VITE_QMS_EXPLORER_URL || QMS_TESTNET_EXPLORER_URL

/** Empty string means same-origin /api (Vite dev proxy or a reverse proxy in production). */
export const RELAYER_URL = (env.VITE_RELAYER_URL ?? '').replace(/\/$/, '')

export const contracts = {
  registry: addr('VITE_SPONSOR_REGISTRY_ADDRESS'),
  vault: addr('VITE_SPONSOR_VAULT_ADDRESS'),
  forwarder: addr('VITE_QMS_FORWARDER_ADDRESS'),
  quotaGuard: addr('VITE_QUOTA_GUARD_ADDRESS'),
  sessionManager: addr('VITE_SESSION_MANAGER_ADDRESS'),
  counter: addr('VITE_GASLESS_COUNTER_ADDRESS'),
}

export const DEFAULT_APP_ID = env.VITE_QMS_APP_ID ?? ''

export const contractsConfigured =
  contracts.registry !== null && contracts.vault !== null && contracts.forwarder !== null &&
  contracts.quotaGuard !== null && contracts.sessionManager !== null
