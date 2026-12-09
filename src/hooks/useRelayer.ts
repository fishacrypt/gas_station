import { useQuery } from '@tanstack/react-query'
import { useBlockNumber, useReadContract, useReadContracts } from 'wagmi'
import { sponsorRegistryAbi, sponsorVaultAbi } from '@qms/abi'
import { api } from '@/lib/api'
import { QMS_CHAIN_ID, contracts } from '@/lib/env'

export function useHealth() {
  return useQuery({ queryKey: ['health'], queryFn: api.health, refetchInterval: 5000, retry: false })
}

export function useRpcStatus() {
  const { data, isError, isLoading } = useBlockNumber({ chainId: QMS_CHAIN_ID, query: { refetchInterval: 6000, retry: false } })
  return { blockNumber: data ?? null, connected: data !== undefined && !isError, loading: isLoading }
}

export function useStats(appId?: string) {
  return useQuery({ queryKey: ['stats', appId ?? 'all'], queryFn: () => api.stats(appId), refetchInterval: 6000, retry: false })
}

export function useRelays(params: { appId?: string; user?: string; limit?: number }) {
  return useQuery({
    queryKey: ['relays', params],
    queryFn: () => api.relays(params),
    refetchInterval: 4000,
    retry: false,
  })
}

export function useAppView(appId: string | undefined) {
  return useQuery({
    queryKey: ['app', appId],
    queryFn: () => api.app(appId as string),
    enabled: Boolean(appId) && /^\d+$/.test(appId ?? ''),
    refetchInterval: 6000,
    retry: false,
  })
}

export function useQuota(appId: string | undefined, user: string | undefined) {
  return useQuery({
    queryKey: ['quota', appId, user],
    queryFn: () => api.quota(appId as string, user),
    enabled: Boolean(appId) && /^\d+$/.test(appId ?? ''),
    refetchInterval: 5000,
    retry: false,
  })
}

/** Reads the registry directly from chain (no relayer needed). */
export function useAppCount() {
  return useReadContract({
    chainId: QMS_CHAIN_ID,
    address: contracts.registry ?? undefined,
    abi: sponsorRegistryAbi,
    functionName: 'appCount',
    query: { enabled: contracts.registry !== null, refetchInterval: 8000 },
  })
}

/** Reads up to `max` applications (id 1..count) straight from the registry. */
export function useAllApps(max = 30) {
  const { data: count } = useAppCount()
  const n = Math.min(Number(count ?? 0n), max)
  const ids = Array.from({ length: n }, (_, i) => BigInt(i + 1))
  const result = useReadContracts({
    contracts: ids.flatMap((id) => [
      { chainId: QMS_CHAIN_ID, address: contracts.registry!, abi: sponsorRegistryAbi, functionName: 'getApp', args: [id] } as const,
      { chainId: QMS_CHAIN_ID, address: contracts.registry!, abi: sponsorRegistryAbi, functionName: 'isActive', args: [id] } as const,
    ]),
    query: { enabled: n > 0 && contracts.registry !== null, refetchInterval: 10_000 },
  })
  const apps = ids.map((id, i) => {
    const app = result.data?.[i * 2]?.result as { sponsor: `0x${string}`; name: string; policy: Record<string, bigint> } | undefined
    const active = result.data?.[i * 2 + 1]?.result as boolean | undefined
    return app ? { id, name: app.name, sponsor: app.sponsor, active: active === true, policy: app.policy } : null
  })
  return { apps: apps.filter((a): a is NonNullable<typeof a> => a !== null), count: Number(count ?? 0n), loading: result.isLoading }
}

/** Sums vault balances and reservations for the given applications, read straight from the vault contract. */
export function useVaultTotals(ids: bigint[]) {
  const result = useReadContracts({
    contracts: ids.flatMap((id) => [
      { chainId: QMS_CHAIN_ID, address: contracts.vault!, abi: sponsorVaultAbi, functionName: 'balanceOf', args: [id] } as const,
      { chainId: QMS_CHAIN_ID, address: contracts.vault!, abi: sponsorVaultAbi, functionName: 'reservedOf', args: [id] } as const,
    ]),
    query: { enabled: ids.length > 0 && contracts.vault !== null, refetchInterval: 10_000 },
  })
  if (!result.data) return null
  let balance = 0n
  let reserved = 0n
  ids.forEach((_, i) => {
    balance += (result.data[i * 2]?.result) ?? 0n
    reserved += (result.data[i * 2 + 1]?.result) ?? 0n
  })
  return { balance, reserved, available: balance - reserved }
}
