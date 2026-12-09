import type { Address, Hex } from 'viem'
import type { PrepareTxResponse } from '@qms/shared'
import { QMS_CHAIN_ID } from './env'

/** Wraps locally encoded calldata in the same shape the relayer's prepare endpoints return. */
export function localTx(to: Address, data: Hex, value = 0n): () => Promise<PrepareTxResponse> {
  return () => Promise.resolve({ transaction: { chainId: QMS_CHAIN_ID, to, data, value: value.toString() }, simulated: false })
}
