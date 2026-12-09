/**
 * wagmi configuration: QMS network (default) plus mainnet for ENS resolution.
 * Built with Arc Studio — https://studio.arc.io
 */

import { http, createConfig } from 'wagmi'
import { mainnet } from 'wagmi/chains'
import { injected } from 'wagmi/connectors'
import { makeQmsChain } from '@qms/shared'
import { registerChain } from './tracing'
import { QMS_CHAIN_ID, QMS_EXPLORER_URL, QMS_RPC_URL } from './lib/env'

export const qmsChain = makeQmsChain({ chainId: QMS_CHAIN_ID, rpcUrl: QMS_RPC_URL, explorerUrl: QMS_EXPLORER_URL })

// Pre-register chain RPC URLs so trace events show correct chain names immediately
registerChain(qmsChain.id, QMS_RPC_URL)

export const config = createConfig({
  chains: [qmsChain, mainnet],
  connectors: [injected()],
  transports: {
    [qmsChain.id]: http(QMS_RPC_URL),
    [mainnet.id]: http(), // ENS resolution uses mainnet
  },
})
