import { encodeFunctionData, type Address, type Hex } from 'viem'
import { sessionManagerAbi, sponsorRegistryAbi } from '@qms/abi'
import { hashPermissions } from '@qms/shared'
import type { RelayerConfig } from '../config'
import type { Clients } from '../rpc'
import type { RelayerSigner } from '../signer/relayerSigner'
import { ApiError } from '../api/http'
import { classifySimulationError } from '../simulator/errors'

export interface SessionRegistration {
  user: Address
  sessionKey: Address
  appId: bigint
  permissionsHash: Hex
  expiry: bigint
  maxCalls: number
  salt: bigint
}

export interface SessionTxResult {
  txHash: Hex
  /** CONFIRMED once mined successfully; PENDING if still unmined after the wait; REVERTED otherwise. */
  status: 'CONFIRMED' | 'PENDING' | 'REVERTED'
}

/**
 * Submits user-signed session registrations and revocations. Both contract entry points verify the user's
 * EIP-712 signature themselves, so the relayer can neither forge nor widen a session.
 * The relayer pays this gas itself; it is not reimbursed from a sponsor vault (see docs/security.md).
 */
export class SessionService {
  constructor(
    private readonly cfg: RelayerConfig,
    private readonly clients: Clients,
    private readonly signer: RelayerSigner,
  ) {}

  async register(
    auth: SessionRegistration,
    targets: Address[],
    selectors: Hex[],
    signature: Hex,
  ): Promise<SessionTxResult> {
    const { publicClient, account } = this.clients
    if (hashPermissions(targets, selectors) !== auth.permissionsHash) {
      throw new ApiError(400, 'BAD_REQUEST', 'permissionsHash does not match targets and selectors')
    }
    const active = await publicClient.readContract({
      address: this.cfg.addresses.registry, abi: sponsorRegistryAbi, functionName: 'isActive', args: [auth.appId],
    })
    if (!active) throw new ApiError(422, 'APP_INACTIVE')
    const authorized = await publicClient.readContract({
      address: this.cfg.addresses.registry, abi: sponsorRegistryAbi, functionName: 'isRelayer', args: [auth.appId, account.address],
    })
    if (!authorized) throw new ApiError(422, 'RELAYER_NOT_AUTHORIZED')

    const args = [auth, targets, selectors, signature] as const
    return this.submit(
      () => publicClient.simulateContract({
        address: this.cfg.addresses.sessionManager, abi: sessionManagerAbi, functionName: 'registerSession', args, account,
      }),
      encodeFunctionData({ abi: sessionManagerAbi, functionName: 'registerSession', args }),
    )
  }

  revoke(user: Address, sessionKey: Address, deadline: bigint, signature: Hex): Promise<SessionTxResult> {
    const { publicClient, account } = this.clients
    const args = [user, sessionKey, deadline, signature] as const
    return this.submit(
      () => publicClient.simulateContract({
        address: this.cfg.addresses.sessionManager, abi: sessionManagerAbi, functionName: 'revokeSessionWithSig', args, account,
      }),
      encodeFunctionData({ abi: sessionManagerAbi, functionName: 'revokeSessionWithSig', args }),
    )
  }

  private async submit(simulate: () => Promise<unknown>, data: Hex): Promise<SessionTxResult> {
    const { publicClient, account } = this.clients
    try {
      await simulate()
    } catch (err) {
      const c = classifySimulationError(err)
      throw new ApiError(c.rpc ? 503 : 422, c.code, c.message)
    }
    const to = this.cfg.addresses.sessionManager
    const [gas, gasPrice] = await Promise.all([
      publicClient.estimateGas({ account, to, data }),
      publicClient.getGasPrice(),
    ])
    const { hash } = await this.signer.send({
      to, data, value: 0n, gas: (gas * 12n) / 10n, gasPrice,
    })
    try {
      const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 30_000 })
      return { txHash: hash, status: receipt.status === 'success' ? 'CONFIRMED' : 'REVERTED' }
    } catch {
      return { txHash: hash, status: 'PENDING' }
    }
  }
}
