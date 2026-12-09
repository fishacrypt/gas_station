import { useCallback, useState } from 'react'
import { useAccount, usePublicClient, useSendTransaction, useSwitchChain } from 'wagmi'
import type { Hex, TransactionReceipt } from 'viem'
import type { PrepareTxResponse } from '@qms/shared'
import { QMS_CHAIN_ID } from '@/lib/env'
import { RelayerApiError } from '@/lib/api'

export type TxPhase = 'idle' | 'preparing' | 'signing' | 'confirming' | 'success' | 'error'

export interface TxState {
  phase: TxPhase
  label: string
  hash: Hex | null
  error: string | null
}

const IDLE: TxState = { phase: 'idle', label: '', hash: null, error: null }

function friendly(err: unknown): string | null {
  if (err instanceof RelayerApiError) return `${err.code}: ${err.message}`
  const msg = err instanceof Error ? err.message : String(err)
  if (/user rejected|denied|4001/i.test(msg)) return null // cancelled by the user, not an error
  if (/insufficient funds/i.test(msg)) return 'Insufficient QMS in your wallet to pay for this transaction.'
  return msg.split('\n')[0] ?? 'Transaction failed.'
}

/**
 * Runs one sponsor-signed transaction: the relayer API builds and dry-runs calldata, the user's wallet signs
 * and broadcasts it, and the receipt is read from chain. Success is only reported once the receipt says so.
 */
export function useSponsorTx() {
  const { address, chainId } = useAccount()
  const { switchChainAsync } = useSwitchChain()
  const { sendTransactionAsync } = useSendTransaction()
  const publicClient = usePublicClient({ chainId: QMS_CHAIN_ID })
  const [state, setState] = useState<TxState>(IDLE)

  const run = useCallback(
    async (label: string, prepare: (from: `0x${string}`) => Promise<PrepareTxResponse>): Promise<TransactionReceipt | null> => {
      if (!address) {
        setState({ ...IDLE, phase: 'error', label, error: 'Connect your wallet first.' })
        return null
      }
      try {
        setState({ ...IDLE, phase: 'preparing', label })
        if (chainId !== QMS_CHAIN_ID) await switchChainAsync({ chainId: QMS_CHAIN_ID })
        const { transaction } = await prepare(address)
        setState({ ...IDLE, phase: 'signing', label })
        const hash = await sendTransactionAsync({
          chainId: QMS_CHAIN_ID,
          to: transaction.to,
          data: transaction.data,
          value: BigInt(transaction.value),
        })
        setState({ phase: 'confirming', label, hash, error: null })
        const receipt = await publicClient?.waitForTransactionReceipt({ hash })
        if (!receipt) throw new Error('No RPC client available to confirm the transaction.')
        if (receipt.status !== 'success') {
          setState({ phase: 'error', label, hash, error: 'The transaction reverted onchain.' })
          return null
        }
        setState({ phase: 'success', label, hash, error: null })
        return receipt
      } catch (err) {
        const message = friendly(err)
        setState(message === null ? IDLE : { phase: 'error', label, hash: null, error: message })
        return null
      }
    },
    [address, chainId, publicClient, sendTransactionAsync, switchChainAsync],
  )

  return { state, run, reset: () => setState(IDLE), busy: ['preparing', 'signing', 'confirming'].includes(state.phase) }
}
