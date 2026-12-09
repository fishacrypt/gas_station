import { BaseError, ContractFunctionRevertedError, type Abi } from 'viem'
import {
  qmsForwarderAbi,
  quotaGuardAbi,
  sessionManagerAbi,
  sponsorRegistryAbi,
  sponsorVaultAbi,
} from '@qms/abi'
import type { ErrorCode } from '@qms/shared'
import { isRpcFailure } from '../rpc'

/** Forwarder ABI plus every custom error the forwarder can bubble up from the other contracts. */
export const forwarderWithAllErrors: Abi = (() => {
  const seen = new Set<string>()
  const errors: Abi[number][] = []
  for (const abi of [qmsForwarderAbi, quotaGuardAbi, sponsorVaultAbi, sessionManagerAbi, sponsorRegistryAbi] as readonly Abi[]) {
    for (const item of abi) {
      if (item.type !== 'error') continue
      const key = `${item.name}(${item.inputs.map((i) => i.type).join(',')})`
      if (seen.has(key)) continue
      seen.add(key)
      errors.push(item)
    }
  }
  return [...(qmsForwarderAbi as readonly Abi[number][]), ...errors] as Abi
})()

const REVERT_TO_CODE: Record<string, ErrorCode> = {
  InactiveApp: 'APP_INACTIVE',
  UnknownApp: 'APP_INACTIVE',
  UnauthorizedRelayer: 'RELAYER_NOT_AUTHORIZED',
  RequestExpired: 'REQUEST_EXPIRED',
  InvalidFee: 'FEE_CAP_EXCEEDED',
  InvalidGasLimit: 'GAS_LIMIT_EXCEEDED',
  CallNotAllowed: 'CALL_NOT_ALLOWED',
  InvalidNonce: 'INVALID_NONCE',
  InvalidSigner: 'INVALID_SIGNATURE',
  InvalidSession: 'INVALID_SIGNATURE',
  ECDSAInvalidSignature: 'INVALID_SIGNATURE',
  ECDSAInvalidSignatureLength: 'INVALID_SIGNATURE',
  AppTxQuotaExceeded: 'QUOTA_EXCEEDED',
  UserTxQuotaExceeded: 'QUOTA_EXCEEDED',
  AppGasQuotaExceeded: 'QUOTA_EXCEEDED',
  AppSpendQuotaExceeded: 'QUOTA_EXCEEDED',
  InsufficientFunds: 'INSUFFICIENT_SPONSOR_FUNDS',
  EnforcedPause: 'APP_INACTIVE',
}

export interface ClassifiedError {
  code: ErrorCode
  message: string
  rpc: boolean
}

/** Maps a viem simulation failure to a stable API error code. */
export function classifySimulationError(err: unknown): ClassifiedError {
  if (isRpcFailure(err)) {
    return { code: 'RPC_UNAVAILABLE', message: 'Chain RPC is unavailable.', rpc: true }
  }
  if (err instanceof BaseError) {
    const revert = err.walk((e) => e instanceof ContractFunctionRevertedError)
    if (revert instanceof ContractFunctionRevertedError) {
      const name = revert.data?.errorName
      if (name) {
        return {
          code: REVERT_TO_CODE[name] ?? 'SIMULATION_FAILED',
          message: `Simulation reverted: ${name}`,
          rpc: false,
        }
      }
      return { code: 'SIMULATION_FAILED', message: `Simulation reverted: ${revert.reason ?? 'unknown reason'}`, rpc: false }
    }
    return { code: 'SIMULATION_FAILED', message: err.shortMessage, rpc: false }
  }
  return { code: 'SIMULATION_FAILED', message: err instanceof Error ? err.message : 'Simulation failed', rpc: false }
}
