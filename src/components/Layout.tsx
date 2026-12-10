import { NavLink, Outlet } from 'react-router-dom'
import { ConnectKitButton } from 'connectkit'
import { Fuel, Wallet } from 'lucide-react'
import clsx from 'clsx'
import { useHealth, useRpcStatus } from '@/hooks/useRelayer'
import { shortAddr } from '@/lib/format'
import { Notice } from './ui'

const NAV = [
  { to: '/', label: 'Overview', end: true },
  { to: '/sponsor', label: 'Sponsor Console' },
  { to: '/applications', label: 'Applications' },
  { to: '/developers', label: 'Developer Portal' },
  { to: '/playground', label: 'Gasless Playground' },
  { to: '/analytics', label: 'Analytics' },
  { to: '/docs', label: 'Documentation' },
]

function Dot({ ok, pending }: { ok: boolean; pending?: boolean }) {
  return <span className={clsx('h-1.5 w-1.5 rounded-full', pending ? 'bg-mute' : ok ? 'bg-lime animate-pulseDot' : 'bg-danger')} />
}

function StatusPills() {
  const rpc = useRpcStatus()
  const health = useHealth()
  const relayerOk = health.data?.status === 'ok'
  const relayerDegraded = health.data?.status === 'degraded'
  return (
    <div className="flex flex-wrap items-center justify-end gap-2 font-mono text-[10px] uppercase tracking-wider text-mute">
      <span className="flex items-center gap-1.5 rounded border border-line px-2 py-1" title={rpc.blockNumber !== null ? `Block ${rpc.blockNumber}` : 'RPC unreachable'}>
        <Dot ok={rpc.connected} pending={rpc.loading} /> RPC
      </span>
      <span
        className="flex items-center gap-1.5 rounded border border-line px-2 py-1"
        title={health.data ? `Relayer ${shortAddr(health.data.relayer.address)}` : 'Relayer unreachable'}
      >
        <Dot ok={relayerOk && !relayerDegraded} pending={health.isLoading} /> Relayer{relayerDegraded ? ' degraded' : ''}
      </span>
    </div>
  )
}

export default function Layout() {
  return (
    <div className="app-frame relative flex min-h-dvh flex-col">
      <div className="grid-bg pointer-events-none absolute inset-x-0 top-0 h-[640px]" aria-hidden />
      <header className="app-header sticky top-0 z-40 border-b border-line bg-ink/80 backdrop-blur-xl">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-x-4 gap-y-3 px-3 py-3 sm:px-6">
          <NavLink to="/" className="brand-mark flex items-center gap-2.5">
            <span className="grid h-9 w-9 place-items-center rounded-sm border border-blue-900/10 bg-lime text-white shadow-[3px_3px_0_rgba(36,35,31,.16)]">
              <Fuel className="h-4 w-4" strokeWidth={2.5} />
            </span>
            <span className="whitespace-nowrap font-display text-base font-bold tracking-tight">
              QMS <span className="text-lime">Gas</span>
            </span>
          </NavLink>
          <nav className="hidden min-w-0 flex-1 items-center justify-center gap-1 overflow-x-auto xl:flex" aria-label="Primary">
            {NAV.map((n) => (
              <NavLink
                key={n.to}
                to={n.to}
                end={n.end}
                className={({ isActive }) => clsx('rounded-md px-3 py-2 text-sm transition-colors', isActive ? 'bg-surface text-lime' : 'text-mute hover:text-paper')}
              >
                {n.label}
              </NavLink>
            ))}
          </nav>
          <div className="ml-auto flex min-w-0 shrink-0 items-center justify-end">
            <ConnectKitButton.Custom>
              {({ isConnected, show, address }) => (
                <button type="button" onClick={show} className="btn-primary !min-h-[40px] max-w-full !whitespace-nowrap !px-3 text-xs sm:!px-4 sm:text-sm">
                  <Wallet className="h-4 w-4" />
                  {isConnected && address ? shortAddr(address) : 'Connect Wallet'}
                </button>
              )}
            </ConnectKitButton.Custom>
          </div>
        </div>
        <nav className="flex min-w-0 gap-1 overflow-x-auto border-t border-line px-3 py-1 xl:hidden" aria-label="Primary mobile">
          {NAV.map((n) => (
            <NavLink
              key={n.to}
              to={n.to}
              end={n.end}
              className={({ isActive }) => clsx('shrink-0 rounded-md px-3 py-2.5 text-sm', isActive ? 'bg-surface text-lime' : 'text-mute')}
            >
              {n.label}
            </NavLink>
          ))}
        </nav>
      </header>
      <main className="relative mx-auto w-full max-w-7xl flex-1 px-4 py-10 sm:px-6 sm:py-14">
        <Outlet />
      </main>
      <footer className="relative border-t border-line px-4 py-5 sm:px-6">
        <div className="mx-auto flex max-w-7xl flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="font-mono text-[10px] uppercase tracking-[0.1em] text-mute">QMS Gas · Activate once. Run gasless afterwards.</p>
          <div className="flex justify-end"><StatusPills /></div>
        </div>
      </footer>
    </div>
  )
}
