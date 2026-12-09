import { useState } from 'react'
import { formatEther, formatGwei, parseEther, parseGwei } from 'viem'
import { useGasPrice } from 'wagmi'
import { QMS_CHAIN_ID } from '@/lib/env'
import type { AppView } from '@/lib/api'
import { Field } from './ui'

export interface PolicyPayload {
  dailyTxQuota: string
  perUserDailyTxQuota: string
  dailyGasQuota: string
  dailyReimbursementCap: string
  maxGasPerTx: string
  maxFeePerGas: string
  expiry: string
}

interface FormState {
  dailyTxQuota: string
  perUserDailyTxQuota: string
  dailyGasQuota: string
  maxGasPerTx: string
  maxFeeGwei: string
  capQms: string
  expiryDays: string
}

const DEFAULTS: FormState = {
  dailyTxQuota: '1000',
  perUserDailyTxQuota: '20',
  dailyGasQuota: '50000000',
  maxGasPerTx: '300000',
  maxFeeGwei: '50',
  capQms: '5',
  expiryDays: '0',
}

function fromPolicy(p: AppView['policy']): FormState {
  const expiry = Number(p.expiry)
  return {
    dailyTxQuota: p.dailyTxQuota,
    perUserDailyTxQuota: p.perUserDailyTxQuota,
    dailyGasQuota: p.dailyGasQuota,
    maxGasPerTx: p.maxGasPerTx,
    maxFeeGwei: formatGwei(BigInt(p.maxFeePerGas)),
    capQms: formatEther(BigInt(p.dailyReimbursementCap)),
    expiryDays: expiry === 0 ? '0' : String(Math.max(0, Math.ceil((expiry - Date.now() / 1000) / 86400))),
  }
}

/** Returns a payload or a human readable problem. Mirrors the registry's onchain validation. */
export function toPayload(f: FormState): PolicyPayload | string {
  try {
    const int = (v: string, name: string) => {
      if (!/^\d+$/.test(v.trim())) throw new Error(`${name} must be a whole number`)
      return BigInt(v.trim())
    }
    const dailyTx = int(f.dailyTxQuota, 'Daily transactions')
    const perUser = int(f.perUserDailyTxQuota, 'Per-user quota')
    const dailyGas = int(f.dailyGasQuota, 'Gas-unit quota')
    const maxGas = int(f.maxGasPerTx, 'Max gas per call')
    const days = Number(f.expiryDays)
    if (!Number.isFinite(days) || days < 0) throw new Error('Expiry must be 0 (never) or a number of days')
    if (dailyTx === 0n || maxGas === 0n) throw new Error('Daily transactions and max gas per call must be above zero')
    if (perUser > dailyTx) throw new Error('Per-user quota cannot exceed the daily transaction quota')
    if (maxGas > dailyGas) throw new Error('Max gas per call cannot exceed the gas-unit quota')
    const maxFee = parseGwei(f.maxFeeGwei.trim() || '0')
    if (maxFee === 0n) throw new Error('Fee cap must be above zero')
    return {
      dailyTxQuota: dailyTx.toString(),
      perUserDailyTxQuota: perUser.toString(),
      dailyGasQuota: dailyGas.toString(),
      dailyReimbursementCap: parseEther(f.capQms.trim() || '0').toString(),
      maxGasPerTx: maxGas.toString(),
      maxFeePerGas: maxFee.toString(),
      expiry: days === 0 ? '0' : String(Math.floor(Date.now() / 1000 + days * 86400)),
    }
  } catch (e) {
    return e instanceof Error ? e.message : 'Invalid policy'
  }
}

export default function PolicyForm({
  initial, submitLabel, busy, onSubmit, children,
}: {
  initial?: AppView['policy']
  submitLabel: string
  busy: boolean
  onSubmit: (p: PolicyPayload) => void
  children?: React.ReactNode
}) {
  const [f, setF] = useState<FormState>(initial ? fromPolicy(initial) : DEFAULTS)
  const [problem, setProblem] = useState<string | null>(null)
  const { data: gasPrice } = useGasPrice({ chainId: QMS_CHAIN_ID, query: { retry: false } })
  const set = (k: keyof FormState) => (e: React.ChangeEvent<HTMLInputElement>) => setF((s) => ({ ...s, [k]: e.target.value }))

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        const out = toPayload(f)
        if (typeof out === 'string') return setProblem(out)
        setProblem(null)
        onSubmit(out)
      }}
      className="space-y-4"
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Daily transaction quota"><input className="input" inputMode="numeric" value={f.dailyTxQuota} onChange={set('dailyTxQuota')} /></Field>
        <Field label="Per-user daily quota"><input className="input" inputMode="numeric" value={f.perUserDailyTxQuota} onChange={set('perUserDailyTxQuota')} /></Field>
        <Field label="Gas-unit quota / day" hint="Charged at each request's signed gas limit."><input className="input" inputMode="numeric" value={f.dailyGasQuota} onChange={set('dailyGasQuota')} /></Field>
        <Field label="Max gas per call"><input className="input" inputMode="numeric" value={f.maxGasPerTx} onChange={set('maxGasPerTx')} /></Field>
        <Field label="Fee cap (gwei)" hint={gasPrice ? `Current network gas price: ${formatGwei(gasPrice)} gwei` : 'Network gas price unavailable'}>
          <input className="input" inputMode="decimal" value={f.maxFeeGwei} onChange={set('maxFeeGwei')} />
        </Field>
        <Field label="Daily reimbursement cap (QMS)"><input className="input" inputMode="decimal" value={f.capQms} onChange={set('capQms')} /></Field>
        <Field label="Sponsorship expiry (days, 0 = never)"><input className="input" inputMode="numeric" value={f.expiryDays} onChange={set('expiryDays')} /></Field>
      </div>
      {children}
      {problem && <p className="text-sm text-danger">{problem}</p>}
      <button type="submit" disabled={busy} className="btn-primary">{submitLabel}</button>
    </form>
  )
}
