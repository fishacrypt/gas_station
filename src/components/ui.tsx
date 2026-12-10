import type { ReactNode } from 'react'
import { AlertTriangle, ExternalLink, Info, Loader2, CheckCircle2, XCircle } from 'lucide-react'
import clsx from 'clsx'
import type { RelayStatus } from '@qms/shared'
import { QMS_EXPLORER_URL } from '@/lib/env'
import { explorerAddressUrl, explorerTxUrl } from '@qms/shared'
import { shortAddr, shortHash } from '@/lib/format'
import type { TxState } from '@/hooks/useSponsorTx'

export function Card({ children, className }: { children: ReactNode; className?: string }) {
  return <section className={clsx('glass paper-card rounded-xl p-5 sm:p-6 transition-shadow duration-200 hover:shadow-[7px_8px_0_rgba(36,35,31,.09),0_20px_46px_rgba(55,48,34,.07)]', className)}>{children}</section>
}

export function SectionTitle({ eyebrow, title, children }: { eyebrow?: string; title: string; children?: ReactNode }) {
  return (
    <div className="page-heading mb-7 flex flex-wrap items-end justify-between gap-4">
      <div>
        {eyebrow && <p className="label section-scribble mb-2">{eyebrow}</p>}
        <h2 className="font-display text-2xl font-semibold tracking-tight text-balance sm:text-3xl">{title}</h2>
      </div>
      {children}
    </div>
  )
}

export function Stat({ label, value, sub, tone }: { label: string; value: ReactNode; sub?: ReactNode; tone?: 'lime' | 'volt' }) {
  return (
    <div className="stat-paper rounded-lg border border-line bg-ink/60 p-4">
      <p className="label">{label}</p>
      <p className={clsx('mt-2 font-display text-2xl font-semibold tabular-nums tracking-tight', tone === 'lime' && 'text-lime', tone === 'volt' && 'text-volt')}>
        {value}
      </p>
      {sub && <p className="mt-1 text-xs text-mute">{sub}</p>}
    </div>
  )
}

const STATUS_STYLE: Record<RelayStatus, string> = {
  RECEIVED: 'border-mute/40 text-mute',
  VALIDATING: 'border-mute/40 text-mute',
  SIMULATING: 'border-volt/40 text-volt',
  SUBMITTED: 'border-volt/50 text-volt',
  INCLUDED: 'border-lime/50 text-lime',
  FINALIZED: 'border-lime bg-lime/10 text-lime',
  REJECTED: 'border-danger/40 text-danger',
  EXECUTION_FAILED: 'border-danger bg-danger/10 text-danger',
}

export function StatusPill({ status }: { status: RelayStatus }) {
  return (
    <span className={clsx('inline-flex items-center rounded border px-2 py-0.5 font-mono text-[10px] uppercase tracking-wider', STATUS_STYLE[status])}>
      {status.replace('_', ' ')}
    </span>
  )
}

export function Badge({ children, tone = 'lime' }: { children: ReactNode; tone?: 'lime' | 'volt' | 'mute' | 'danger' }) {
  const tones = { lime: 'border-lime/40 text-lime', volt: 'border-volt/40 text-volt', mute: 'border-mute/40 text-mute', danger: 'border-danger/40 text-danger' }
  return <span className={clsx('inline-flex items-center rounded-sm border px-2 py-1 font-mono text-[10px] uppercase tracking-[0.1em]', tones[tone])}>{children}</span>
}

export function Notice({ tone = 'info', title, children }: { tone?: 'info' | 'warn' | 'error'; title?: string; children: ReactNode }) {
  const Icon = tone === 'info' ? Info : AlertTriangle
  return (
    <div className={clsx('flex gap-3 rounded-sm border p-4 text-sm shadow-[2px_3px_0_rgba(36,35,31,.04)]', tone === 'info' && 'border-line bg-[#fffdf7]/80 text-mute', tone === 'warn' && 'border-volt/30 bg-[#e9bd5d]/15 text-[#6e501c]', tone === 'error' && 'border-danger/40 bg-[#b53d36]/5 text-[#8f302b]')}>
      <Icon className={clsx('mt-0.5 h-4 w-4 shrink-0', tone === 'info' ? 'text-mute' : tone === 'warn' ? 'text-volt' : 'text-danger')} />
      <div>
        {title && <p className="mb-0.5 font-semibold text-ink">{title}</p>}
        <div className="text-pretty">{children}</div>
      </div>
    </div>
  )
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="label mb-1.5 block">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-mute">{hint}</span>}
    </label>
  )
}

export function AddressLink({ address }: { address: string }) {
  return (
    <a href={explorerAddressUrl(QMS_EXPLORER_URL, address)} target="_blank" rel="noopener noreferrer" className="font-mono text-xs font-semibold text-[#24231f] opacity-100 hover:text-[#2855d9]">
      {shortAddr(address)}
    </a>
  )
}

export function TxLink({ hash }: { hash: string }) {
  return (
    <a href={explorerTxUrl(QMS_EXPLORER_URL, hash)} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-mono text-xs text-lime hover:text-volt">
      {shortHash(hash)}
      <ExternalLink className="h-3 w-3" />
    </a>
  )
}

/** Inline transaction state. Only reports what the wallet and the chain have confirmed. */
export function TxStatus({ state }: { state: TxState }) {
  if (state.phase === 'idle') return null
  const copy: Record<string, string> = {
    preparing: 'Building and dry-running the transaction…',
    signing: 'Confirm in your wallet…',
    confirming: 'Waiting for the transaction to be mined…',
    success: `${state.label} confirmed onchain.`,
    error: state.error ?? 'Failed.',
  }
  const busy = state.phase === 'preparing' || state.phase === 'signing' || state.phase === 'confirming'
  return (
    <div className={clsx('mt-4 flex flex-wrap items-center gap-3 rounded-lg border p-3 text-sm', state.phase === 'error' ? 'border-danger/40' : state.phase === 'success' ? 'border-lime/40' : 'border-line')}>
      {busy && <Loader2 className="h-4 w-4 animate-spin text-volt" />}
      {state.phase === 'success' && <CheckCircle2 className="h-4 w-4 text-lime" />}
      {state.phase === 'error' && <XCircle className="h-4 w-4 text-danger" />}
      <span className="text-pretty">{copy[state.phase]}</span>
      {state.hash && <TxLink hash={state.hash} />}
    </div>
  )
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty-paper rounded-sm border border-dashed border-line p-8 text-center text-sm text-mute text-pretty shadow-[2px_3px_0_rgba(36,35,31,.04)]">{children}</div>
}
