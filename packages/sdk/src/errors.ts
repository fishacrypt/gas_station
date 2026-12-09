import type { ErrorCode, RelayRecord } from '@qms/shared'

export type SdkErrorCode =
  | ErrorCode
  | 'SESSION_MISSING'
  | 'SESSION_EXPIRED'
  | 'SESSION_EXHAUSTED'
  | 'INVALID_PERMISSION'
  | 'WALLET_REQUIRED'
  | 'WRONG_CHAIN'
  | 'NETWORK'
  | 'TIMEOUT'
  | 'EXECUTION_FAILED'

/** Structured error thrown by every SDK method. */
export class QMSGasStationError extends Error {
  readonly code: SdkErrorCode
  readonly status?: number
  /** The relay record when the failure is a REJECTED or EXECUTION_FAILED request. */
  readonly relay?: RelayRecord

  constructor(code: SdkErrorCode, message: string, extra: { status?: number; relay?: RelayRecord } = {}) {
    super(message)
    this.name = 'QMSGasStationError'
    this.code = code
    this.status = extra.status
    this.relay = extra.relay
  }
}
