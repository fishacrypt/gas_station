import { randomUUID } from 'node:crypto'
import {
  encodeFunctionData,
  keccak256,
  recoverTypedDataAddress,
  toBytes,
  type Hex,
} from 'viem'
import { qmsForwarderAbi, quotaGuardAbi, sessionManagerAbi, sponsorRegistryAbi, sponsorVaultAbi } from '@qms/abi'
import {
  forwardRequestTypes,
  forwarderDomain,
  requestFromJson,
  requestToJson,
  toForwarderStruct,
  type ErrorCode,
  type ForwardRequest,
  type ForwardRequestJson,
  type RelayRecord,
} from '@qms/shared'
import type { RelayerConfig } from '../config'
import type { RelayDb } from '../db'
import { isRpcFailure, type Clients } from '../rpc'
import type { RelayerSigner } from '../signer/relayerSigner'
import { classifySimulationError, forwarderWithAllErrors } from '../simulator/errors'
import { ApiError } from '../api/http'

/** Rejections that say nothing about the request itself; the same request may be submitted again. */
const TRANSIENT_CODES: readonly ErrorCode[] = ['RPC_UNAVAILABLE', 'RELAYER_UNDERFUNDED', 'INTERNAL']

class Rejection extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message)
  }
}

export interface RelayInput {
  request: ForwardRequestJson
  signature: Hex
  idempotencyKey?: string
}

export class RelayService {
  /** Fixed gas overhead read from the forwarder (reserved = (gas + overhead) * maxFeePerGas). */
  gasOverhead = 200_000n

  constructor(
    private readonly cfg: RelayerConfig,
    private readonly clients: Clients,
    private readonly signer: RelayerSigner,
    private readonly db: RelayDb,
  ) {}

  async init(): Promise<void> {
    this.gasOverhead = await this.clients.publicClient.readContract({
      address: this.cfg.addresses.forwarder,
      abi: qmsForwarderAbi,
      functionName: 'GAS_OVERHEAD',
    })
  }

  reservedFor(req: ForwardRequest): bigint {
    return (req.gas + this.gasOverhead) * req.maxFeePerGas
  }

  /** Validate, simulate and submit. Returns once the request is SUBMITTED or REJECTED. */
  async submit(input: RelayInput): Promise<RelayRecord> {
    const req = requestFromJson(input.request)
    const requestHash = keccak256(toBytes(JSON.stringify([requestToJson(req), input.signature.toLowerCase()])))
    const key = input.idempotencyKey ?? requestHash

    const existing = this.db.getByIdempotencyKey(key)
    let id: string
    if (existing) {
      if (existing.request_hash !== requestHash) {
        throw new ApiError(409, 'IDEMPOTENCY_CONFLICT', 'Idempotency key reused with a different request.')
      }
      const transient = existing.status === 'REJECTED' && existing.rejection_code !== null &&
        TRANSIENT_CODES.includes(existing.rejection_code)
      if (!transient) return this.db.get(existing.id) as RelayRecord
      id = existing.id
      this.db.update(id, { status: 'RECEIVED', rejection_code: null, rejection_message: null })
    } else {
      id = randomUUID()
      this.db.insert({
        id,
        idempotencyKey: key,
        requestHash,
        appId: req.appId.toString(),
        user: req.from,
        recipient: req.to,
        selector: (req.data.length >= 10 ? req.data.slice(0, 10) : '0x') as Hex,
        requestJson: JSON.stringify(requestToJson(req)),
        signature: input.signature,
        quotaGas: req.gas.toString(),
      })
    }

    try {
      this.db.update(id, { status: 'VALIDATING' })
      const gasPrice = await this.validate(req, input.signature)
      this.db.update(id, { status: 'SIMULATING' })
      const gas = await this.simulate(req, input.signature, gasPrice)
      const { hash, nonce } = await this.send(req, input.signature, gas, gasPrice)
      this.db.update(id, {
        status: 'SUBMITTED',
        tx_hash: hash,
        relayer_nonce: nonce,
        relayer_addr: this.signer.address,
        reserved_wei: this.reservedFor(req).toString(),
      })
    } catch (err) {
      const rejection = err instanceof Rejection
        ? err
        : isRpcFailure(err)
          ? new Rejection('RPC_UNAVAILABLE', 'Chain RPC is unavailable.')
          : new Rejection('INTERNAL', 'Unexpected relayer error.')
      if (!(err instanceof Rejection) && !isRpcFailure(err)) console.error('[relay] unexpected error', err)
      this.db.update(id, {
        status: 'REJECTED',
        rejection_code: rejection.code,
        rejection_message: rejection.message,
      })
    }
    return this.db.get(id) as RelayRecord
  }

  /** Cheap checks first, then onchain reads. Returns the gas price to submit with. */
  private async validate(req: ForwardRequest, signature: Hex): Promise<bigint> {
    const { publicClient, account } = this.clients
    if (req.value !== 0n) {
      throw new Rejection('BAD_REQUEST', 'Sponsored calls must have zero value. Gas sponsorship does not fund native-QMS transfers.')
    }
    const dataBytes = (req.data.length - 2) / 2
    if (dataBytes < 4) throw new Rejection('CALL_NOT_ALLOWED', 'Calldata must include a function selector.')
    if (dataBytes > this.cfg.maxCalldataBytes) {
      throw new Rejection('CALLDATA_TOO_LARGE', `Calldata is ${dataBytes} bytes; limit is ${this.cfg.maxCalldataBytes}.`)
    }
    if (req.gas === 0n || req.gas > this.cfg.maxGasPerRequest) {
      throw new Rejection('GAS_LIMIT_EXCEEDED', `Signed gas must be between 1 and ${this.cfg.maxGasPerRequest}.`)
    }
    if (req.deadline <= BigInt(Math.floor(Date.now() / 1000) + 5)) {
      throw new Rejection('REQUEST_EXPIRED', 'Deadline has passed or is too close to submit.')
    }

    let signer: string
    try {
      signer = await recoverTypedDataAddress({
        domain: forwarderDomain(this.cfg.chainId, this.cfg.addresses.forwarder),
        types: forwardRequestTypes,
        primaryType: 'ForwardRequest',
        message: toForwarderStruct(req),
        signature,
      })
    } catch {
      throw new Rejection('INVALID_SIGNATURE', 'Signature is malformed.')
    }

    const selector = req.data.slice(0, 10) as Hex
    const [active, authorized, callAllowed, nonce, remaining, available, gasPrice, balance, sessionOk] = await Promise.all([
      publicClient.readContract({ address: this.cfg.addresses.registry, abi: sponsorRegistryAbi, functionName: 'isActive', args: [req.appId] }),
      publicClient.readContract({ address: this.cfg.addresses.registry, abi: sponsorRegistryAbi, functionName: 'isRelayer', args: [req.appId, account.address] }),
      publicClient.readContract({ address: this.cfg.addresses.registry, abi: sponsorRegistryAbi, functionName: 'isCallAllowed', args: [req.appId, req.to, selector] }),
      publicClient.readContract({ address: this.cfg.addresses.forwarder, abi: qmsForwarderAbi, functionName: 'nonces', args: [req.from] }),
      publicClient.readContract({ address: this.cfg.addresses.quotaGuard, abi: quotaGuardAbi, functionName: 'remaining', args: [req.appId, req.from] }),
      publicClient.readContract({ address: this.cfg.addresses.vault, abi: sponsorVaultAbi, functionName: 'availableOf', args: [req.appId] }),
      publicClient.getGasPrice(),
      publicClient.getBalance({ address: account.address }),
      signer.toLowerCase() === req.from.toLowerCase()
        ? Promise.resolve(true)
        : publicClient.readContract({
            address: this.cfg.addresses.sessionManager,
            abi: sessionManagerAbi,
            functionName: 'isCallAllowedForSession',
            args: [req.from, signer as `0x${string}`, req.appId, req.to, selector, 0n],
          }),
    ])

    if (!active) throw new Rejection('APP_INACTIVE', ERROR_MESSAGES.APP_INACTIVE)
    if (!authorized) throw new Rejection('RELAYER_NOT_AUTHORIZED', ERROR_MESSAGES.RELAYER_NOT_AUTHORIZED)
    if (!callAllowed) throw new Rejection('CALL_NOT_ALLOWED', ERROR_MESSAGES.CALL_NOT_ALLOWED)
    if (!sessionOk) throw new Rejection('INVALID_SIGNATURE', 'Signer is not the user and holds no valid session for this call.')
    if (nonce !== req.nonce) throw new Rejection('INVALID_NONCE', `Expected nonce ${nonce}, received ${req.nonce}.`)

    const [appTx, userTx, gasUnits, reimbursement] = remaining
    const maxCost = this.reservedFor(req)
    if (appTx < 1n || userTx < 1n || gasUnits < req.gas || reimbursement < maxCost) {
      throw new Rejection('QUOTA_EXCEEDED', 'An onchain quota (app tx, user tx, gas units or reimbursement cap) is exhausted.')
    }
    if (available < maxCost) throw new Rejection('INSUFFICIENT_SPONSOR_FUNDS', ERROR_MESSAGES.INSUFFICIENT_SPONSOR_FUNDS)

    if (gasPrice > req.maxFeePerGas) {
      throw new Rejection('FEE_TOO_LOW', `Network gas price ${gasPrice} exceeds signed maxFeePerGas ${req.maxFeePerGas}.`)
    }
    const submitPrice = (gasPrice * 110n) / 100n
    const price = submitPrice > req.maxFeePerGas ? req.maxFeePerGas : submitPrice
    const worstCase = (req.gas + this.gasOverhead + 100_000n) * price
    if (balance < worstCase + this.cfg.minRelayerBalanceWei / 100n) {
      throw new Rejection('RELAYER_UNDERFUNDED', ERROR_MESSAGES.RELAYER_UNDERFUNDED)
    }
    return price
  }

  /** Dry-runs execute() from the relayer account and returns a buffered gas limit. */
  private async simulate(req: ForwardRequest, signature: Hex, gasPrice: bigint): Promise<bigint> {
    const { publicClient, account } = this.clients
    try {
      const { result } = await publicClient.simulateContract({
        address: this.cfg.addresses.forwarder,
        abi: forwarderWithAllErrors,
        functionName: 'execute',
        args: [toForwarderStruct(req), signature],
        account,
        value: 0n,
        gasPrice,
      })
      const [success] = result as readonly [boolean, Hex]
      if (!success) {
        // execute() does not revert when the target reverts, and would still consume sponsor quota and funds.
        throw new Rejection('SIMULATION_FAILED', 'The target call would revert. Nothing was submitted.')
      }
      const estimate = await publicClient.estimateContractGas({
        address: this.cfg.addresses.forwarder,
        abi: forwarderWithAllErrors,
        functionName: 'execute',
        args: [toForwarderStruct(req), signature],
        account,
        value: 0n,
        gasPrice,
      })
      return (estimate * BigInt(10_000 + this.cfg.gasBufferBps)) / 10_000n
    } catch (err) {
      if (err instanceof Rejection) throw err
      const c = classifySimulationError(err)
      throw new Rejection(c.code, c.message)
    }
  }

  private send(req: ForwardRequest, signature: Hex, gas: bigint, gasPrice: bigint) {
    const data = encodeFunctionData({
      abi: qmsForwarderAbi,
      functionName: 'execute',
      args: [toForwarderStruct(req), signature],
    })
    return this.signer.send({ to: this.cfg.addresses.forwarder, data, value: 0n, gas, gasPrice })
  }
}

const ERROR_MESSAGES = {
  APP_INACTIVE: 'The application is not active (paused, expired or unknown).',
  RELAYER_NOT_AUTHORIZED: 'This relayer is not authorized by the application sponsor.',
  CALL_NOT_ALLOWED: 'Target contract or function selector is not allowed by the application.',
  INSUFFICIENT_SPONSOR_FUNDS: 'The sponsor vault balance cannot cover the reservation for this request.',
  RELAYER_UNDERFUNDED: 'The relayer wallet balance is too low to submit this transaction.',
} as const
