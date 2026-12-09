import type { Address, Hex } from 'viem'
import type { Clients } from '../rpc'

export interface SendParams {
  to: Address
  data: Hex
  value: bigint
  gas: bigint
  gasPrice: bigint
}

/**
 * Dedicated relayer wallet. The private key lives only in this process (loaded from the environment)
 * and is never serialized, logged or returned over the API.
 *
 * Transactions are serialized through a queue and use an explicitly managed nonce so concurrent API
 * requests cannot collide. After any send failure the cached nonce is discarded and re-synced from the
 * node's pending count, which also recovers from dropped transactions.
 */
export class RelayerSigner {
  private chain: Promise<unknown> = Promise.resolve()
  private nextNonce: number | null = null

  constructor(private readonly clients: Clients) {}

  get address(): Address {
    return this.clients.account.address
  }

  get cachedNonce(): number | null {
    return this.nextNonce
  }

  send(params: SendParams): Promise<{ hash: Hex; nonce: number }> {
    const run = async (): Promise<{ hash: Hex; nonce: number }> => {
      if (this.nextNonce === null) {
        this.nextNonce = await this.clients.publicClient.getTransactionCount({
          address: this.address,
          blockTag: 'pending',
        })
      }
      const nonce = this.nextNonce
      try {
        const hash = await this.clients.walletClient.sendTransaction({
          account: this.clients.account,
          chain: this.clients.chain,
          to: params.to,
          data: params.data,
          value: params.value,
          gas: params.gas,
          gasPrice: params.gasPrice,
          nonce,
          type: 'legacy',
        })
        this.nextNonce = nonce + 1
        return { hash, nonce }
      } catch (err) {
        this.nextNonce = null
        throw err
      }
    }
    const result = this.chain.then(run, run)
    this.chain = result.catch(() => undefined)
    return result
  }
}
