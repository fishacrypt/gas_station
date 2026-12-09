import {
  BaseError,
  createPublicClient,
  createWalletClient,
  http,
  type Account,
  type Chain,
  type PublicClient,
  type Transport,
  type WalletClient,
} from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { assertChainId, makeQmsChain } from '@qms/shared'
import type { RelayerConfig } from './config'

export interface Clients {
  chain: Chain
  account: Account
  publicClient: PublicClient<Transport, Chain>
  walletClient: WalletClient<Transport, Chain, Account>
}

export function createClients(config: RelayerConfig): Clients {
  const chain = makeQmsChain({ chainId: config.chainId, rpcUrl: config.rpcUrl, explorerUrl: config.explorerUrl })
  // viem retries transient transport errors itself; submissions are never blindly retried (see signer).
  const transport = http(config.rpcUrl, { retryCount: 3, retryDelay: 250, timeout: 10_000 })
  const account = privateKeyToAccount(config.relayerPrivateKey)
  return {
    chain,
    account,
    publicClient: createPublicClient({ chain, transport }),
    walletClient: createWalletClient({ account, chain, transport }),
  }
}

/** Network validation before the relayer serves any request. */
export async function verifyChain(clients: Clients, expectedChainId: number): Promise<void> {
  assertChainId(await clients.publicClient.getChainId(), expectedChainId)
}

const TRANSPORT_ERRORS = new Set([
  'HttpRequestError',
  'TimeoutError',
  'RpcRequestError',
  'WebSocketRequestError',
  'UnknownRpcError',
])

/** True when the failure is an RPC/transport problem rather than a contract revert. */
export function isRpcFailure(err: unknown): boolean {
  if (err instanceof BaseError) {
    const hit = err.walk((e) => e instanceof Error && TRANSPORT_ERRORS.has(e.name))
    if (hit) return true
  }
  const message = err instanceof Error ? err.message : String(err)
  return /fetch failed|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|network error/i.test(message)
}
