import { encodeFunctionData, isAddress, zeroAddress, type Address, type Hex } from 'viem'
import { quotaGuardAbi, sponsorRegistryAbi, sponsorVaultAbi } from '@qms/abi'
import type { PrepareTxResponse, QuotaResponse, UnsignedTransaction } from '@qms/shared'
import type { RelayerConfig } from '../config'
import type { Clients } from '../rpc'
import { ApiError } from '../api/http'
import { classifySimulationError } from '../simulator/errors'

export interface PolicyInput {
  dailyTxQuota: bigint
  perUserDailyTxQuota: bigint
  dailyGasQuota: bigint
  dailyReimbursementCap: bigint
  maxGasPerTx: bigint
  maxFeePerGas: bigint
  expiry: bigint
}

const U128 = (1n << 128n) - 1n
const U64 = (1n << 64n) - 1n

function big(body: Record<string, unknown>, key: string, max: bigint): bigint {
  const v = body[key]
  if (typeof v !== 'string' && typeof v !== 'number') throw new ApiError(400, 'BAD_REQUEST', `${key} is required`)
  let n: bigint
  try {
    n = BigInt(v)
  } catch {
    throw new ApiError(400, 'BAD_REQUEST', `${key} must be an integer`)
  }
  if (n < 0n || n > max) throw new ApiError(400, 'BAD_REQUEST', `${key} is out of range`)
  return n
}

export function parsePolicy(raw: unknown): PolicyInput {
  if (typeof raw !== 'object' || raw === null) throw new ApiError(400, 'BAD_REQUEST', 'policy object is required')
  const b = raw as Record<string, unknown>
  const policy: PolicyInput = {
    dailyTxQuota: big(b, 'dailyTxQuota', U128),
    perUserDailyTxQuota: big(b, 'perUserDailyTxQuota', U128),
    dailyGasQuota: big(b, 'dailyGasQuota', U128),
    dailyReimbursementCap: big(b, 'dailyReimbursementCap', U128),
    maxGasPerTx: big(b, 'maxGasPerTx', U64),
    maxFeePerGas: big(b, 'maxFeePerGas', U128),
    expiry: big(b, 'expiry', U64),
  }
  // Mirrors SponsorRegistry policy validation so errors surface before the wallet prompt.
  if (policy.maxGasPerTx === 0n || policy.maxFeePerGas === 0n || policy.dailyTxQuota === 0n) {
    throw new ApiError(400, 'BAD_REQUEST', 'maxGasPerTx, maxFeePerGas and dailyTxQuota must be non-zero')
  }
  if (policy.perUserDailyTxQuota > policy.dailyTxQuota) {
    throw new ApiError(400, 'BAD_REQUEST', 'perUserDailyTxQuota cannot exceed dailyTxQuota')
  }
  if (policy.maxGasPerTx > policy.dailyGasQuota) {
    throw new ApiError(400, 'BAD_REQUEST', 'maxGasPerTx cannot exceed dailyGasQuota')
  }
  return policy
}

export function parseAppId(raw: string): bigint {
  if (!/^\d{1,30}$/.test(raw)) throw new ApiError(400, 'BAD_REQUEST', 'App id must be a positive integer')
  const id = BigInt(raw)
  if (id === 0n) throw new ApiError(400, 'BAD_REQUEST', 'App id must be a positive integer')
  return id
}

export function parseAddress(raw: unknown, field: string): Address {
  if (typeof raw !== 'string' || !isAddress(raw)) throw new ApiError(400, 'BAD_REQUEST', `${field} must be a valid address`)
  return raw
}

export class AppsService {
  constructor(
    private readonly cfg: RelayerConfig,
    private readonly clients: Clients,
  ) {}

  /**
   * The relayer never holds sponsor keys, so sponsor operations are returned as unsigned transactions for the
   * sponsor's wallet. When `from` is supplied the call is dry-run first so reverts are reported here.
   */
  async prepare(to: Address, data: Hex, value: bigint, from: Address | undefined): Promise<PrepareTxResponse> {
    const transaction: UnsignedTransaction = { chainId: this.cfg.chainId, to, data, value: value.toString() }
    if (!from) return { transaction, simulated: false, note: 'Pass `from` (the sponsor wallet) to dry-run this transaction.' }
    try {
      await this.clients.publicClient.call({ account: from, to, data, value })
      return { transaction, simulated: true }
    } catch (err) {
      const c = classifySimulationError(err)
      throw new ApiError(c.rpc ? 503 : 422, c.code, c.message)
    }
  }

  registerApp(name: string, sponsor: Address, policy: PolicyInput) {
    if (name.length === 0 || name.length > 64) throw new ApiError(400, 'BAD_REQUEST', 'name must be 1-64 characters')
    return encodeFunctionData({ abi: sponsorRegistryAbi, functionName: 'registerApp', args: [name, sponsor, policy] })
  }

  setPolicy(appId: bigint, policy: PolicyInput) {
    return encodeFunctionData({ abi: sponsorRegistryAbi, functionName: 'setPolicy', args: [appId, policy] })
  }

  setActive(appId: bigint, active: boolean) {
    return encodeFunctionData({ abi: sponsorRegistryAbi, functionName: 'setActive', args: [appId, active] })
  }

  deposit(appId: bigint) {
    return encodeFunctionData({ abi: sponsorVaultAbi, functionName: 'depositFor', args: [appId] })
  }

  async getApp(appId: bigint) {
    const { publicClient, account } = this.clients
    const count = await publicClient.readContract({ address: this.cfg.addresses.registry, abi: sponsorRegistryAbi, functionName: 'appCount' })
    if (appId > count) throw new ApiError(404, 'NOT_FOUND', `Application ${appId} does not exist`)
    const day = BigInt(Math.floor(Date.now() / 86_400_000))
    const [app, active, balance, reserved, available, relayerAuthorized, usage] = await Promise.all([
      publicClient.readContract({ address: this.cfg.addresses.registry, abi: sponsorRegistryAbi, functionName: 'getApp', args: [appId] }),
      publicClient.readContract({ address: this.cfg.addresses.registry, abi: sponsorRegistryAbi, functionName: 'isActive', args: [appId] }),
      publicClient.readContract({ address: this.cfg.addresses.vault, abi: sponsorVaultAbi, functionName: 'balanceOf', args: [appId] }),
      publicClient.readContract({ address: this.cfg.addresses.vault, abi: sponsorVaultAbi, functionName: 'reservedOf', args: [appId] }),
      publicClient.readContract({ address: this.cfg.addresses.vault, abi: sponsorVaultAbi, functionName: 'availableOf', args: [appId] }),
      publicClient.readContract({ address: this.cfg.addresses.registry, abi: sponsorRegistryAbi, functionName: 'isRelayer', args: [appId, account.address] }),
      publicClient.readContract({ address: this.cfg.addresses.quotaGuard, abi: quotaGuardAbi, functionName: 'usage', args: [appId, zeroAddress, day] }),
    ])
    return {
      appId: appId.toString(),
      name: app.name,
      sponsor: app.sponsor,
      pendingSponsor: app.pendingSponsor,
      active,
      configuredActive: app.active,
      policy: Object.fromEntries(Object.entries(app.policy).map(([k, v]) => [k, v.toString()])),
      vault: { balanceWei: balance.toString(), reservedWei: reserved.toString(), availableWei: available.toString() },
      relayer: { address: account.address, authorized: relayerAuthorized },
      today: { day: day.toString(), appTx: usage[0].toString(), gasUnits: usage[2].toString(), reimbursementWei: usage[3].toString() },
    }
  }

  async getQuota(appId: bigint, user: Address | null): Promise<QuotaResponse> {
    const [appTx, userTx, gasUnits, reimbursement] = await this.clients.publicClient.readContract({
      address: this.cfg.addresses.quotaGuard,
      abi: quotaGuardAbi,
      functionName: 'remaining',
      args: [appId, user ?? zeroAddress],
    })
    return {
      appId: appId.toString(),
      user,
      day: Math.floor(Date.now() / 86_400_000).toString(),
      remaining: {
        appTx: appTx.toString(),
        userTx: userTx.toString(),
        gasUnits: gasUnits.toString(),
        reimbursementWei: reimbursement.toString(),
      },
    }
  }
}
