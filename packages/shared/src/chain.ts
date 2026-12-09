import { defineChain, type Chain } from 'viem'

/** QMS Testnet facts supplied by the QMS team. Override per deployment through environment variables. */
export const QMS_TESTNET_CHAIN_ID = 19480
export const QMS_TESTNET_RPC_URL = 'https://rpc.testnet.qms.finance'
export const QMS_TESTNET_EXPLORER_URL = 'https://testnet.qmsscan.io'
export const QMS_DECIMALS = 18

export interface QmsChainOptions {
  chainId?: number
  rpcUrl?: string
  explorerUrl?: string
}

/** Build the QMS chain definition. Used by the frontend, relayer, SDK and scripts. */
export function makeQmsChain(options: QmsChainOptions = {}): Chain {
  const chainId = options.chainId ?? QMS_TESTNET_CHAIN_ID
  const rpcUrl = options.rpcUrl || QMS_TESTNET_RPC_URL
  const explorerUrl = options.explorerUrl || QMS_TESTNET_EXPLORER_URL
  return defineChain({
    id: chainId,
    name: chainId === QMS_TESTNET_CHAIN_ID ? 'QMS Testnet' : `QMS Network (${chainId})`,
    nativeCurrency: { name: 'QMS', symbol: 'QMS', decimals: QMS_DECIMALS },
    rpcUrls: { default: { http: [rpcUrl] } },
    blockExplorers: { default: { name: 'QMSScan', url: explorerUrl } },
    testnet: true,
  })
}

export const qmsTestnet = makeQmsChain()

export function explorerTxUrl(explorerUrl: string, hash: string): string {
  return `${explorerUrl.replace(/\/$/, '')}/tx/${hash}`
}

export function explorerAddressUrl(explorerUrl: string, address: string): string {
  return `${explorerUrl.replace(/\/$/, '')}/address/${address}`
}

/** Throws unless the RPC reports the expected chain id. Call before any transaction or deployment. */
export function assertChainId(actual: number, expected: number): void {
  if (actual !== expected) {
    throw new Error(`Wrong network: RPC reports chain ${actual}, expected ${expected}.`)
  }
}
