import { useState } from 'react'
import { useAccount } from 'wagmi'
import TxTable from '@/components/TxTable'
import { Card, Notice, SectionTitle, Stat } from '@/components/ui'
import { useAllApps, useAppView, useHealth, useQuota, useRelays, useStats, useVaultTotals } from '@/hooks/useRelayer'
import { DEFAULT_APP_ID } from '@/lib/env'
import { formatInt, formatQms, formatQmsPrecise } from '@/lib/format'

function Meter({ label, used, limit }: { label: string; used: bigint; limit: bigint }) {
  const pct = limit > 0n ? Number((used * 100n) / limit) : 0
  return (
    <div>
      <div className="flex justify-between font-mono text-[11px] uppercase tracking-wider text-mute">
        <span>{label}</span>
        <span className="tabular-nums text-paper/80">{formatInt(used)} / {formatInt(limit)} ({Math.min(pct, 100)}%)</span>
      </div>
      <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-ink"><div className="h-full rounded-full bg-lime" style={{ width: `${Math.min(pct, 100)}%` }} /></div>
    </div>
  )
}

export default function Analytics() {
  const { address } = useAccount()
  const [appId, setAppId] = useState(DEFAULT_APP_ID)
  const stats = useStats(appId || undefined)
  const health = useHealth()
  const { apps } = useAllApps()
  const totals = useVaultTotals(appId ? apps.filter((a) => a.id.toString() === appId).map((a) => a.id) : apps.map((a) => a.id))
  const app = useAppView(appId || undefined)
  const userQuota = useQuota(appId || undefined, address)
  const relays = useRelays({ appId: appId || undefined, limit: 50 })
  const s = stats.data
  const sponsored = s ? (s.byStatus.INCLUDED ?? 0) + (s.byStatus.FINALIZED ?? 0) : null

  return (
    <div className="page-shell page-analytics space-y-10">
      <SectionTitle eyebrow="Analytics" title="Spending, quotas and outcomes">
        <input className="input !w-44 font-mono" inputMode="numeric" placeholder="All apps (ID)" value={appId} onChange={(e) => setAppId(e.target.value.replace(/\D/g, ''))} aria-label="Filter by application ID" />
      </SectionTitle>
      {stats.isError && <Notice tone="warn" title="Relayer API offline">Transaction analytics come from the relayer database. Vault balances below are still read from chain.</Notice>}

      <section>
        <p className="label mb-3">Outcomes recorded by this relayer</p>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Stat label="Sponsored transactions" value={sponsored === null ? 'n/a' : formatInt(sponsored)} sub="mined, sponsored call succeeded" tone="lime" />
          <Stat label="Failed transactions" value={s ? formatInt(s.byStatus.EXECUTION_FAILED ?? 0) : 'n/a'} sub="mined but reverted, or sponsored call reverted" />
          <Stat label="Rejected requests" value={s ? formatInt(s.byStatus.REJECTED ?? 0) : 'n/a'} sub="refused before submission, no gas spent" />
          <Stat label="In flight" value={s ? formatInt((s.byStatus.SUBMITTED ?? 0) + (s.byStatus.SIMULATING ?? 0) + (s.byStatus.VALIDATING ?? 0) + (s.byStatus.RECEIVED ?? 0)) : 'n/a'} sub="not yet mined" />
        </div>
      </section>

      <section>
        <p className="label mb-3">Money, three different numbers</p>
        <div className="grid gap-3 md:grid-cols-3">
          <Stat label="Reserved (upper bound)" value={s ? `${formatQmsPrecise(s.reservedWei)} QMS` : 'n/a'} sub="locked per request before it runs, then released. Sum over mined requests." />
          <Stat label="Reimbursement credited" value={s ? `${formatQmsPrecise(s.reimbursedWei)} QMS` : 'n/a'} sub="contract's estimate (measured gas + fixed overhead), credited to the relayer" tone="volt" />
          <Stat label="Actual gas expenditure" value={s ? `${formatQmsPrecise(s.relayerCostWei)} QMS` : 'n/a'} sub="what the relayer paid, from receipts. Reconciles against the credit." tone="lime" />
        </div>
        <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Stat label="Sponsor deposits" value={totals ? `${formatQms(totals.balance)} QMS` : 'n/a'} sub="vault balance" />
          <Stat label="Available balance" value={totals ? `${formatQms(totals.available)} QMS` : 'n/a'} sub={totals ? `${formatQms(totals.reserved)} QMS reserved now` : undefined} />
          <Stat label="Relayer credits unclaimed" value={health.data ? `${formatQmsPrecise(health.data.relayer.creditsWei)} QMS` : 'n/a'} sub="onchain, claimable by the relayer" />
          <Stat label="Relayer wallet" value={health.data ? `${formatQms(health.data.relayer.balanceWei, 3)} QMS` : 'n/a'} sub={health.data?.relayer.lowBalance ? 'LOW: refill to keep relaying' : 'gas float'} />
        </div>
      </section>

      <section>
        <p className="label mb-3">Quota consumption (today, UTC)</p>
        {!appId ? <Notice>Enter an application ID to see its quota consumption.</Notice> : !app.data ? <Notice>Application data unavailable.</Notice> : (
          <div className="grid gap-6 lg:grid-cols-2">
            <Card>
              <h3 className="mb-4 font-display text-base font-semibold">Application #{app.data.appId}</h3>
              <div className="space-y-4">
                <Meter label="Transactions" used={BigInt(app.data.today.appTx)} limit={BigInt(app.data.policy.dailyTxQuota)} />
                <Meter label="Gas units" used={BigInt(app.data.today.gasUnits)} limit={BigInt(app.data.policy.dailyGasQuota)} />
                <Meter label="Reimbursement (wei)" used={BigInt(app.data.today.reimbursementWei)} limit={BigInt(app.data.policy.dailyReimbursementCap)} />
              </div>
            </Card>
            <Card>
              <h3 className="mb-4 font-display text-base font-semibold">Your user quota</h3>
              {!address ? <p className="text-sm text-mute">Connect a wallet to see your quota.</p> : userQuota.data ? (
                <div className="space-y-4">
                  <Meter label="Transactions used" used={BigInt(app.data.policy.perUserDailyTxQuota) - BigInt(userQuota.data.remaining.userTx)} limit={BigInt(app.data.policy.perUserDailyTxQuota)} />
                  <p className="text-xs text-mute">{userQuota.data.remaining.userTx} of {app.data.policy.perUserDailyTxQuota} requests remain today.</p>
                </div>
              ) : <p className="text-sm text-mute">Unavailable.</p>}
            </Card>
          </div>
        )}
      </section>

      <section>
        <p className="label mb-3">Transaction explorer</p>
        <TxTable relays={relays.data?.relays} loading={relays.isLoading} error={relays.isError} />
      </section>
    </div>
  )
}
