import { Link } from 'react-router-dom'
import { ArrowRight, ShieldCheck, KeyRound, Zap } from 'lucide-react'
import HeroViz from '@/components/HeroViz'
import TxTable from '@/components/TxTable'
import { Badge, Card, Notice, SectionTitle, Stat } from '@/components/ui'
import { useAllApps, useHealth, useRelays, useStats, useVaultTotals } from '@/hooks/useRelayer'
import { contractsConfigured } from '@/lib/env'
import { formatInt, formatQms } from '@/lib/format'

const BADGES = [
  { icon: ShieldCheck, label: 'On-chain quota protection' },
  { icon: Zap, label: 'Zero QMS required for sponsored users' },
  { icon: KeyRound, label: 'One-time session authorization' },
]

export default function Overview() {
  const { apps, count } = useAllApps()
  const totals = useVaultTotals(apps.map((a) => a.id))
  const stats = useStats()
  const health = useHealth()
  const relays = useRelays({ limit: 6 })
  const onchain = stats.data ? (stats.data.byStatus.INCLUDED ?? 0) + (stats.data.byStatus.FINALIZED ?? 0) + (stats.data.byStatus.EXECUTION_FAILED ?? 0) : null
  const na = !contractsConfigured

  return (
    <div className="page-shell page-overview space-y-16">
      <section className="grid items-center gap-10 lg:grid-cols-[1.05fr_1fr]">
        <div>
          <Badge tone="volt">QMS Testnet · Gas sponsorship infrastructure</Badge>
          <h1 className="mt-6 font-display text-5xl font-bold leading-[0.95] tracking-[-0.04em] text-balance sm:text-6xl xl:text-7xl">
            ACTIVATE ONCE.
            <br />
            <span className="text-lime">RUN GASLESS</span>
            <br />
            AFTERWARDS.
          </h1>
          <p className="mt-6 max-w-[58ch] text-pretty text-base text-mute sm:text-lg">
            Gas sponsorship infrastructure for the next generation of QMS applications. Fund your application once, sponsor eligible user transactions automatically and enforce every sponsorship limit on-chain.
          </p>
          <ul className="mt-6 flex flex-wrap gap-2">
            {BADGES.map(({ icon: Icon, label }) => (
              <li key={label} className="flex items-center gap-2 rounded-sm border border-line bg-surface/60 px-3 py-2 font-mono text-[10px] uppercase tracking-[0.1em] text-paper/90">
                <Icon className="h-3.5 w-3.5 text-lime" /> {label}
              </li>
            ))}
          </ul>
          <div className="mt-8 flex flex-wrap gap-3">
            <Link to="/sponsor" className="btn-primary">
              Launch Sponsor Console <ArrowRight className="h-4 w-4" />
            </Link>
            <Link to="/playground" className="btn-ghost">Explore Gasless Playground</Link>
          </div>
        </div>
        <HeroViz />
      </section>

      <section>
        <SectionTitle eyebrow="Live network data" title="Protocol overview">
          <Badge tone="mute">Read from chain and the relayer. Nothing here is demo data.</Badge>
        </SectionTitle>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
          <Stat label="Sponsored transactions" value={onchain === null ? 'n/a' : formatInt(onchain)} sub="mined by this relayer" tone="lime" />
          <Stat label="Active applications" value={na ? 'n/a' : `${apps.filter((a) => a.active).length} / ${count}`} sub="active / registered" />
          <Stat label="Sponsor deposits" value={totals ? `${formatQms(totals.balance)} QMS` : 'n/a'} sub="held in the vault, all apps" />
          <Stat label="Available balance" value={totals ? `${formatQms(totals.available)} QMS` : 'n/a'} sub={totals ? `${formatQms(totals.reserved)} QMS reserved` : 'deposits minus reservations'} tone="volt" />
          <Stat label="Relayer" value={health.data ? (health.data.status === 'ok' ? 'Online' : 'Degraded') : 'Offline'} sub={health.data ? `${formatQms(health.data.relayer.balanceWei, 3)} QMS for gas` : 'API unreachable'} />
        </div>
        {totals === null && !na && apps.length === 0 && (
          <div className="mt-4"><Notice>No applications are registered yet. Register one in the Sponsor Console to see balances here.</Notice></div>
        )}
      </section>

      <section>
        <SectionTitle eyebrow="Execution modes" title="Built on ERC-2771 today" />
        <div className="grid gap-3 md:grid-cols-3">
          {[
            { name: 'ERC-2771 trusted forwarder', state: 'Live', tone: 'lime' as const, text: 'EIP-712 requests, session keys, on-chain quotas and vault reimbursement. Implemented and tested.' },
            { name: 'ERC-4337 smart accounts', state: 'Planned', tone: 'mute' as const, text: 'A paymaster adapter on the same registry, vault and quota contracts. Not implemented.' },
            { name: 'EIP-7702 delegated execution', state: 'Experimental / planned', tone: 'volt' as const, text: 'Depends on QMS support for type-4 transactions, which is not verified. Not implemented.' },
          ].map((m) => (
            <Card key={m.name}>
              <Badge tone={m.tone}>{m.state}</Badge>
              <h3 className="mt-4 font-display text-lg font-semibold">{m.name}</h3>
              <p className="mt-2 text-sm text-mute text-pretty">{m.text}</p>
            </Card>
          ))}
        </div>
      </section>

      <section>
        <SectionTitle eyebrow="Recent activity" title="Latest sponsored transactions">
          <Link to="/analytics" className="text-sm text-lime hover:text-volt">Open analytics</Link>
        </SectionTitle>
        <TxTable relays={relays.data?.relays} loading={relays.isLoading} error={relays.isError} />
      </section>
    </div>
  )
}
