import type { ApiErrorBody, HealthResponse, PrepareTxResponse, QuotaResponse, RelayRecord } from '@qms/shared'
import { RELAYER_URL } from './env'

export class RelayerApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
  ) {
    super(message)
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response
  try {
    res = await fetch(`${RELAYER_URL}${path}`, {
      method,
      headers: { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  } catch {
    throw new RelayerApiError('NETWORK', 'Relayer is unreachable.', 0)
  }
  const json = (await res.json().catch(() => null)) as (T & Partial<ApiErrorBody>) | null
  if (!res.ok || json === null) {
    throw new RelayerApiError(json?.error?.code ?? 'INTERNAL', json?.error?.message ?? `HTTP ${res.status}`, res.status)
  }
  return json
}

export interface AppView {
  appId: string
  name: string
  sponsor: `0x${string}`
  pendingSponsor: `0x${string}`
  active: boolean
  configuredActive: boolean
  policy: Record<'dailyTxQuota' | 'perUserDailyTxQuota' | 'dailyGasQuota' | 'dailyReimbursementCap' | 'maxGasPerTx' | 'maxFeePerGas' | 'expiry', string>
  vault: { balanceWei: string; reservedWei: string; availableWei: string }
  relayer: { address: `0x${string}`; authorized: boolean }
  today: { day: string; appTx: string; gasUnits: string; reimbursementWei: string }
}

export interface StatsView {
  total: number
  byStatus: Partial<Record<string, number>>
  reservedWei: string
  reimbursedWei: string
  relayerCostWei: string
  quotaGasUnits: string
}

export const api = {
  health: () => request<HealthResponse>('GET', '/api/health'),
  app: (id: string) => request<AppView>('GET', `/api/apps/${id}`),
  quota: (id: string, user?: string) => request<QuotaResponse>('GET', `/api/apps/${id}/quota${user ? `?user=${user}` : ''}`),
  relays: (params: { appId?: string; user?: string; limit?: number }) => {
    const q = new URLSearchParams()
    if (params.appId) q.set('appId', params.appId)
    if (params.user) q.set('user', params.user)
    q.set('limit', String(params.limit ?? 50))
    return request<{ relays: RelayRecord[] }>('GET', `/api/relay?${q.toString()}`)
  },
  stats: (appId?: string) => request<StatsView>('GET', `/api/stats${appId ? `?appId=${appId}` : ''}`),
  prepareRegister: (body: unknown) => request<PrepareTxResponse>('POST', '/api/apps', body),
  prepareDeposit: (id: string, body: unknown) => request<PrepareTxResponse>('POST', `/api/apps/${id}/deposit`, body),
  prepareActivate: (id: string, body: unknown) => request<PrepareTxResponse>('POST', `/api/apps/${id}/activate`, body),
  preparePolicy: (id: string, body: unknown) => request<PrepareTxResponse>('PUT', `/api/apps/${id}/policy`, body),
}
