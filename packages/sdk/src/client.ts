import {
  concat,
  createPublicClient,
  encodeFunctionData,
  getAbiItem,
  http,
  toFunctionSelector,
  type Abi,
  type Address,
  type Hex,
  type PublicClient,
  type WalletClient,
} from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { qmsForwarderAbi, sessionManagerAbi } from '@qms/abi'
import {
  explorerTxUrl,
  forwardRequestTypes,
  forwarderDomain,
  hashPermissions,
  makeQmsChain,
  QMS_TESTNET_EXPLORER_URL,
  QMS_TESTNET_RPC_URL,
  QMS_TESTNET_CHAIN_ID,
  requestToJson,
  revokeSessionTypes,
  sessionAuthorizationTypes,
  sessionDomain,
  toForwarderStruct,
  type ApiErrorBody,
  type ForwardRequest,
  type HealthResponse,
  type QuotaResponse,
  type RelayRecord,
  type RelayStatus,
} from '@qms/shared'
import { QMSGasStationError } from './errors'
import { createMemorySessionStore, type SessionStore } from './store'

export interface GasStationConfig {
  chainId: number
  appId: string | number | bigint
  relayerUrl: string
  /** Defaults to the public QMS Testnet RPC when chainId is 19480. */
  rpcUrl?: string
  explorerUrl?: string
  /** Defaults to the addresses reported by the relayer's /api/health. */
  contracts?: { forwarder: Address; sessionManager: Address }
  /** ABIs by contract address, used to turn function names into selectors and calldata. */
  abis?: Record<string, Abi>
  sessionStore?: SessionStore
  fetch?: typeof fetch
  /** Gas limit used when estimation is unavailable. Default 200000. */
  defaultGas?: bigint
  /** Seconds a signed request stays valid. Default 300. */
  requestTtlSeconds?: number
}

export interface PermissionInput {
  contract: Address
  /** Function names (needs an ABI), signatures like "increment()", or raw 4-byte selectors. */
  functions: string[]
  abi?: Abi
}

export interface ActivateSessionParams {
  wallet: WalletClient
  permissions: PermissionInput[]
  /** Seconds until the session expires. */
  expiresIn: number
  maxCalls: number
}

export interface SessionInfo {
  user: Address
  appId: string
  sessionKey: Address
  expiresAt: number
  maxCalls: number
  permissions: { contract: Address; selectors: Hex[] }[]
  registrationTx: Hex
}

export interface SessionStatus {
  hasLocalKey: boolean
  /** Onchain validity: registered, not revoked, not expired and calls remaining. */
  active: boolean
  revoked: boolean
  expiresAt: number | null
  callsUsed: number
  maxCalls: number
}

export interface ExecuteParams {
  contract: Address
  functionName: string
  args?: readonly unknown[]
  abi?: Abi
  value?: bigint
  gas?: bigint
  /** The session owner. Defaults to the last user who activated a session. */
  user?: Address
  /** Sign with this wallet instead of a session key (one wallet prompt per request). */
  wallet?: WalletClient
  /** Resolve once the transaction reaches this status. Default INCLUDED. Use 'SUBMITTED' to return early. */
  waitFor?: 'SUBMITTED' | 'INCLUDED' | 'FINALIZED'
  timeoutMs?: number
}

export interface ExecuteResult {
  relay: RelayRecord
  txHash: Hex | null
  explorerUrl: string | null
}

const SELECTOR_RE = /^0x[0-9a-fA-F]{8}$/
const ORDER: RelayStatus[] = ['RECEIVED', 'VALIDATING', 'SIMULATING', 'SUBMITTED', 'INCLUDED', 'FINALIZED']

function randomUint256(): bigint {
  const b = crypto.getRandomValues(new Uint8Array(32))
  return BigInt('0x' + Array.from(b, (x) => x.toString(16).padStart(2, '0')).join(''))
}

export class QMSGasStation {
  private readonly appId: bigint
  private readonly store: SessionStore
  private readonly doFetch: typeof fetch
  private readonly publicClient: PublicClient
  private readonly explorer: string
  private contractsCache: { forwarder: Address; sessionManager: Address } | null
  private lastUser: Address | null = null
  private queue: Promise<unknown> = Promise.resolve()
  private policyCache: { at: number; maxFeePerGas: bigint; maxGasPerTx: bigint } | null = null

  constructor(private readonly cfg: GasStationConfig) {
    this.appId = BigInt(cfg.appId)
    this.store = cfg.sessionStore ?? createMemorySessionStore()
    this.doFetch = cfg.fetch ?? ((...a) => fetch(...a))
    this.contractsCache = cfg.contracts ?? null
    this.explorer = cfg.explorerUrl ?? QMS_TESTNET_EXPLORER_URL
    const rpcUrl = cfg.rpcUrl ?? (cfg.chainId === QMS_TESTNET_CHAIN_ID ? QMS_TESTNET_RPC_URL : undefined)
    if (!rpcUrl) throw new QMSGasStationError('BAD_REQUEST', 'rpcUrl is required for chains other than QMS Testnet.')
    this.publicClient = createPublicClient({
      chain: makeQmsChain({ chainId: cfg.chainId, rpcUrl, explorerUrl: this.explorer }),
      transport: http(rpcUrl),
    })
  }

  // ---------------------------------------------------------------- relayer HTTP

  private async http<T>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
    let res: Response
    try {
      res = await this.doFetch(this.cfg.relayerUrl.replace(/\/$/, '') + path, {
        method,
        headers: { 'content-type': 'application/json', ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
    } catch (err) {
      throw new QMSGasStationError('NETWORK', `Cannot reach relayer: ${err instanceof Error ? err.message : String(err)}`)
    }
    const json = (await res.json().catch(() => null)) as (T & Partial<ApiErrorBody> & { relay?: RelayRecord }) | null
    if (!res.ok || json === null) {
      const e = json?.error
      throw new QMSGasStationError((e?.code ?? 'INTERNAL'), e?.message ?? `Relayer returned HTTP ${res.status}`, {
        status: res.status,
        relay: json?.relay,
      })
    }
    return json
  }

  async getHealth(): Promise<HealthResponse> {
    return this.http<HealthResponse>('GET', '/api/health')
  }

  private async contracts(): Promise<{ forwarder: Address; sessionManager: Address }> {
    if (this.contractsCache) return this.contractsCache
    const health = await this.getHealth()
    if (health.chainId !== this.cfg.chainId) {
      throw new QMSGasStationError('WRONG_CHAIN', `Relayer serves chain ${health.chainId}, SDK configured for ${this.cfg.chainId}.`)
    }
    this.contractsCache = {
      forwarder: health.contracts.QMSForwarder,
      sessionManager: health.contracts.SessionManager,
    }
    return this.contractsCache
  }

  // ---------------------------------------------------------------- permissions

  private resolvePermissions(perms: PermissionInput[]): { contract: Address; selectors: Hex[] }[] {
    if (perms.length === 0) throw new QMSGasStationError('INVALID_PERMISSION', 'At least one permission is required.')
    return perms.map((p) => {
      const abi = p.abi ?? this.cfg.abis?.[p.contract.toLowerCase()] ?? this.cfg.abis?.[p.contract]
      const selectors = p.functions.map((fn): Hex => {
        if (SELECTOR_RE.test(fn)) return fn as Hex
        if (fn.includes('(')) return toFunctionSelector(fn)
        const item = abi ? getAbiItem({ abi, name: fn }) : undefined
        if (!item || item.type !== 'function') {
          throw new QMSGasStationError('INVALID_PERMISSION', `Cannot resolve "${fn}" for ${p.contract}: pass an ABI, a signature or a selector.`)
        }
        return toFunctionSelector(item)
      })
      if (selectors.length === 0) throw new QMSGasStationError('INVALID_PERMISSION', `No functions listed for ${p.contract}.`)
      return { contract: p.contract, selectors }
    })
  }

  // ---------------------------------------------------------------- sessions

  /** One wallet signature creates a restricted session; later execute() calls need no wallet prompt. */
  async activateSession(params: ActivateSessionParams): Promise<SessionInfo> {
    const { wallet } = params
    const account = wallet.account
    if (!account) throw new QMSGasStationError('WALLET_REQUIRED', 'The wallet client has no connected account.')
    const walletChain = await wallet.getChainId()
    if (walletChain !== this.cfg.chainId) {
      throw new QMSGasStationError('WRONG_CHAIN', `Wallet is on chain ${walletChain}; switch to chain ${this.cfg.chainId}.`)
    }
    if (!Number.isInteger(params.maxCalls) || params.maxCalls < 1) {
      throw new QMSGasStationError('INVALID_PERMISSION', 'maxCalls must be a positive integer.')
    }
    if (!Number.isInteger(params.expiresIn) || params.expiresIn < 60) {
      throw new QMSGasStationError('INVALID_PERMISSION', 'expiresIn must be at least 60 seconds.')
    }
    const { sessionManager } = await this.contracts()
    const permissions = this.resolvePermissions(params.permissions)
    const targets = permissions.flatMap((p) => p.selectors.map(() => p.contract))
    const selectors = permissions.flatMap((p) => p.selectors)

    // The session key is generated here and its private half never leaves this process.
    const privateKey = generatePrivateKey()
    const sessionKey = privateKeyToAccount(privateKey).address
    const expiry = BigInt(Math.floor(Date.now() / 1000) + params.expiresIn)
    const authorization = {
      user: account.address,
      sessionKey,
      appId: this.appId,
      permissionsHash: hashPermissions(targets, selectors),
      expiry,
      maxCalls: params.maxCalls,
      salt: randomUint256(),
    }
    const signature = await wallet.signTypedData({
      account,
      domain: sessionDomain(this.cfg.chainId, sessionManager),
      types: sessionAuthorizationTypes,
      primaryType: 'SessionAuthorization',
      message: authorization,
    })
    const result = await this.http<{ txHash: Hex; status: 'CONFIRMED' | 'PENDING' | 'REVERTED' }>('POST', '/api/sessions', {
      authorization: {
        ...authorization,
        appId: authorization.appId.toString(),
        expiry: authorization.expiry.toString(),
        salt: authorization.salt.toString(),
        maxCalls: authorization.maxCalls.toString(),
      },
      targets,
      selectors,
      signature,
    })
    if (result.status === 'REVERTED') {
      throw new QMSGasStationError('EXECUTION_FAILED', `Session registration reverted onchain (${result.txHash}).`)
    }
    await this.store.set({
      user: account.address,
      appId: this.appId.toString(),
      sessionKey,
      privateKey,
      expiry: Number(expiry),
      maxCalls: params.maxCalls,
      permissions,
    })
    this.lastUser = account.address
    return {
      user: account.address,
      appId: this.appId.toString(),
      sessionKey,
      expiresAt: Number(expiry),
      maxCalls: params.maxCalls,
      permissions,
      registrationTx: result.txHash,
    }
  }

  /** Combines the locally stored session with the onchain record (the contract is the source of truth). */
  async getSessionStatus(user?: Address): Promise<SessionStatus> {
    const owner = this.requireUser(user)
    const local = await this.store.get(owner, this.appId.toString())
    if (!local) return { hasLocalKey: false, active: false, revoked: false, expiresAt: null, callsUsed: 0, maxCalls: 0 }
    const { sessionManager } = await this.contracts()
    const s = await this.publicClient.readContract({
      address: sessionManager, abi: sessionManagerAbi, functionName: 'getSession', args: [owner, local.sessionKey],
    })
    const valid = await this.publicClient.readContract({
      address: sessionManager, abi: sessionManagerAbi, functionName: 'isSessionValid', args: [owner, local.sessionKey],
    })
    return {
      hasLocalKey: true,
      active: valid,
      revoked: s.revoked,
      expiresAt: Number(s.expiry) || null,
      callsUsed: s.used,
      maxCalls: s.maxCalls,
    }
  }

  /** Revokes onchain (gasless, one wallet signature) and deletes the local key. */
  async revokeSession(params: { wallet: WalletClient }): Promise<{ txHash: Hex }> {
    const account = params.wallet.account
    if (!account) throw new QMSGasStationError('WALLET_REQUIRED', 'The wallet client has no connected account.')
    const local = await this.store.get(account.address, this.appId.toString())
    if (!local) throw new QMSGasStationError('SESSION_MISSING', 'No local session to revoke.')
    const { sessionManager } = await this.contracts()
    const nonce = await this.publicClient.readContract({
      address: sessionManager, abi: sessionManagerAbi, functionName: 'revokeNonces', args: [account.address],
    })
    const deadline = BigInt(Math.floor(Date.now() / 1000) + 600)
    const signature = await params.wallet.signTypedData({
      account,
      domain: sessionDomain(this.cfg.chainId, sessionManager),
      types: revokeSessionTypes,
      primaryType: 'RevokeSession',
      message: { user: account.address, sessionKey: local.sessionKey, nonce, deadline },
    })
    const result = await this.http<{ txHash: Hex; status: string }>(
      'DELETE', `/api/sessions/${account.address}:${local.sessionKey}`, { deadline: deadline.toString(), signature },
    )
    if (result.status === 'REVERTED') throw new QMSGasStationError('EXECUTION_FAILED', `Revocation reverted (${result.txHash}).`)
    await this.store.delete(account.address, this.appId.toString())
    return { txHash: result.txHash }
  }

  // ---------------------------------------------------------------- execution

  /** Signs and submits one sponsored request. Calls for the same SDK instance are serialized (nonces are sequential). */
  execute(params: ExecuteParams): Promise<ExecuteResult> {
    const run = () => this.executeNow(params)
    const next = this.queue.then(run, run)
    this.queue = next.catch(() => undefined)
    return next
  }

  private async executeNow(p: ExecuteParams): Promise<ExecuteResult> {
    const abi = p.abi ?? this.cfg.abis?.[p.contract.toLowerCase()] ?? this.cfg.abis?.[p.contract]
    if (!abi) throw new QMSGasStationError('INVALID_PERMISSION', `No ABI for ${p.contract}. Pass abi or configure abis.`)
    const data = encodeFunctionData({ abi, functionName: p.functionName, args: p.args ?? [] })
    const { forwarder } = await this.contracts()

    let user: Address
    let sessionSigner: ReturnType<typeof privateKeyToAccount> | null = null
    if (p.wallet) {
      if (!p.wallet.account) throw new QMSGasStationError('WALLET_REQUIRED', 'The wallet client has no connected account.')
      user = p.wallet.account.address
    } else {
      user = this.requireUser(p.user)
      const local = await this.store.get(user, this.appId.toString())
      if (!local) throw new QMSGasStationError('SESSION_MISSING', 'No session on this device. Call activateSession first.')
      if (local.expiry <= Math.floor(Date.now() / 1000)) throw new QMSGasStationError('SESSION_EXPIRED', 'The session has expired.')
      sessionSigner = privateKeyToAccount(local.privateKey)
    }

    const [nonce, gasPrice, policy] = await Promise.all([
      this.publicClient.readContract({ address: forwarder, abi: qmsForwarderAbi, functionName: 'nonces', args: [user] }),
      this.publicClient.getGasPrice(),
      this.getPolicyLimits(),
    ])
    const value = p.value ?? 0n
    let gas = p.gas
    if (gas === undefined) {
      try {
        // Impersonate the forwarder and append the sender, exactly as the contract will see the call.
        const est = await this.publicClient.estimateGas({ account: forwarder, to: p.contract, data: concat([data, user]), value })
        gas = (est * 13n) / 10n
      } catch {
        gas = this.cfg.defaultGas ?? 200_000n
      }
    }
    if (gas > policy.maxGasPerTx) gas = policy.maxGasPerTx
    const doubled = gasPrice * 2n
    const maxFeePerGas = doubled > policy.maxFeePerGas ? policy.maxFeePerGas : doubled
    if (maxFeePerGas < gasPrice) {
      throw new QMSGasStationError('FEE_TOO_LOW', `Application fee cap ${policy.maxFeePerGas} is below the network gas price ${gasPrice}.`)
    }
    const request: ForwardRequest = {
      appId: this.appId,
      from: user,
      to: p.contract,
      value,
      gas,
      maxFeePerGas,
      nonce,
      deadline: BigInt(Math.floor(Date.now() / 1000) + (this.cfg.requestTtlSeconds ?? 300)),
      data,
    }
    const typed = {
      domain: forwarderDomain(this.cfg.chainId, forwarder),
      types: forwardRequestTypes,
      primaryType: 'ForwardRequest' as const,
      message: toForwarderStruct(request),
    }
    const signature = sessionSigner
      ? await sessionSigner.signTypedData(typed)
      : await (p.wallet as WalletClient).signTypedData({ account: (p.wallet as WalletClient).account!, ...typed })

    const idempotencyKey = `${user}-${this.appId}-${nonce}-${signature.slice(2, 18)}`
    const { relay } = await this.http<{ relay: RelayRecord }>(
      'POST', '/api/relay', { request: requestToJson(request), signature }, { 'idempotency-key': idempotencyKey },
    )
    const target = p.waitFor ?? 'INCLUDED'
    const final = target === 'SUBMITTED' ? relay : await this.waitForRelay(relay.id, { until: target, timeoutMs: p.timeoutMs })
    return { relay: final, txHash: final.txHash, explorerUrl: final.txHash ? explorerTxUrl(this.explorer, final.txHash) : null }
  }

  async getRelay(id: string): Promise<RelayRecord> {
    return (await this.http<{ relay: RelayRecord }>('GET', `/api/relay/${id}`)).relay
  }

  /** Polls until the relay reaches `until`. Throws for REJECTED and EXECUTION_FAILED; never reports success early. */
  async waitForRelay(id: string, opts: { until?: 'INCLUDED' | 'FINALIZED'; timeoutMs?: number; intervalMs?: number } = {}): Promise<RelayRecord> {
    const until = opts.until ?? 'INCLUDED'
    const deadline = Date.now() + (opts.timeoutMs ?? 120_000)
    for (;;) {
      const relay = await this.getRelay(id)
      if (relay.status === 'REJECTED') {
        throw new QMSGasStationError(relay.rejectionCode ?? 'INTERNAL', relay.rejectionMessage ?? 'Request rejected', { relay })
      }
      if (relay.status === 'EXECUTION_FAILED') {
        throw new QMSGasStationError('EXECUTION_FAILED', relay.failureMessage ?? 'Execution failed onchain', { relay })
      }
      if (ORDER.indexOf(relay.status) >= ORDER.indexOf(until)) return relay
      if (Date.now() > deadline) throw new QMSGasStationError('TIMEOUT', `Relay ${id} is still ${relay.status}.`, { relay })
      await new Promise((r) => setTimeout(r, opts.intervalMs ?? 1500))
    }
  }

  // ---------------------------------------------------------------- queries

  async getQuota(user?: Address): Promise<QuotaResponse> {
    const q = user ?? this.lastUser
    return this.http<QuotaResponse>('GET', `/api/apps/${this.appId}/quota${q ? `?user=${q}` : ''}`)
  }

  explorerTxUrl(hash: string): string {
    return explorerTxUrl(this.explorer, hash)
  }

  private requireUser(user?: Address): Address {
    const u = user ?? this.lastUser
    if (!u) throw new QMSGasStationError('SESSION_MISSING', 'No user. Pass `user` or call activateSession first.')
    return u
  }

  private async getPolicyLimits(): Promise<{ maxFeePerGas: bigint; maxGasPerTx: bigint }> {
    if (this.policyCache && Date.now() - this.policyCache.at < 30_000) return this.policyCache
    const app = await this.http<{ policy: { maxFeePerGas: string; maxGasPerTx: string } }>('GET', `/api/apps/${this.appId}`)
    this.policyCache = { at: Date.now(), maxFeePerGas: BigInt(app.policy.maxFeePerGas), maxGasPerTx: BigInt(app.policy.maxGasPerTx) }
    return this.policyCache
  }
}

/** Create a client for one application. */
export function createQMSGasStation(config: GasStationConfig): QMSGasStation {
  return new QMSGasStation(config)
}
