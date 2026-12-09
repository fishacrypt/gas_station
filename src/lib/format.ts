import { formatEther } from 'viem'

export const shortAddr = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`
export const shortHash = (h: string) => `${h.slice(0, 10)}…${h.slice(-6)}`

/** Wei (18 decimals) to a compact QMS string. */
export function formatQms(wei: bigint | string | null | undefined, maxDecimals = 4): string {
  if (wei === null || wei === undefined) return '–'
  const full = formatEther(BigInt(wei))
  const [whole, frac = ''] = full.split('.')
  const trimmed = frac.slice(0, maxDecimals).replace(/0+$/, '')
  return trimmed ? `${whole}.${trimmed}` : (whole ?? '0')
}

/** Very small amounts (gas costs) need scientific-ish display so they do not read as zero. */
export function formatQmsPrecise(wei: bigint | string | null | undefined): string {
  if (wei === null || wei === undefined) return '–'
  const v = BigInt(wei)
  if (v === 0n) return '0'
  if (v >= 10n ** 14n) return formatQms(v, 6)
  return `${formatEther(v).slice(0, 12)}`
}

export function formatInt(v: bigint | string | number | null | undefined): string {
  if (v === null || v === undefined) return '–'
  return BigInt(v).toLocaleString('en-US')
}

export function timeAgo(ms: number): string {
  const s = Math.max(0, Math.floor((Date.now() - ms) / 1000))
  if (s < 60) return `${s}s ago`
  if (s < 3600) return `${Math.floor(s / 60)}m ago`
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`
  return `${Math.floor(s / 86400)}d ago`
}

export function formatCountdown(seconds: number): string {
  if (seconds <= 0) return 'expired'
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  return h > 0 ? `${h}h ${m}m` : `${m}m ${seconds % 60}s`
}
