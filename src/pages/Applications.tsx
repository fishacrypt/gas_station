import { Link } from 'react-router-dom'
import { formatEther, formatGwei } from 'viem'
import { AddressLink, Badge, Empty, Notice, SectionTitle } from '@/components/ui'
import { useAllApps } from '@/hooks/useRelayer'
import { contractsConfigured } from '@/lib/env'
import { formatInt } from '@/lib/format'

export default function Applications() {
  const { apps, count, loading } = useAllApps(50)
  if (!contractsConfigured) {
    return <Notice tone="warn" title="Contracts not configured">The applications list is read from the SponsorRegistry. Set the VITE_*_ADDRESS variables first.</Notice>
  }
  return (
    <div className="page-shell page-applications space-y-6">
      <SectionTitle eyebrow="Registry" title="Applications">
        <Badge tone="mute">{count} registered</Badge>
      </SectionTitle>
      {loading && apps.length === 0 ? <Empty>Loading registry…</Empty> : apps.length === 0 ? (
        <Empty>No applications are registered yet. <Link to="/sponsor" className="text-lime">Register the first one.</Link></Empty>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-line">
          <table className="w-full min-w-[760px] text-left text-sm">
            <thead className="bg-surface/70">
              <tr className="label">{['ID', 'Name', 'Sponsor', 'Status', 'Daily tx', 'Per user', 'Max gas', 'Fee cap (gwei)', 'Daily cap (QMS)'].map((h) => <th key={h} className="px-4 py-3 font-normal">{h}</th>)}</tr>
            </thead>
            <tbody className="divide-y divide-line">
              {apps.map((a) => (
                <tr key={a.id.toString()} className="hover:bg-surface/50">
                  <td className="px-4 py-3 font-mono tabular-nums">#{a.id.toString()}</td>
                  <td className="px-4 py-3"><Link to="/sponsor" onClick={() => localStorage.setItem('qms-gs:app-id', a.id.toString())} className="font-medium hover:text-lime">{a.name}</Link></td>
                  <td className="px-4 py-3"><AddressLink address={a.sponsor} /></td>
                  <td className="px-4 py-3"><Badge tone={a.active ? 'lime' : 'volt'}>{a.active ? 'active' : 'inactive'}</Badge></td>
                  <td className="px-4 py-3 font-mono text-xs tabular-nums">{formatInt(a.policy.dailyTxQuota)}</td>
                  <td className="px-4 py-3 font-mono text-xs tabular-nums">{formatInt(a.policy.perUserDailyTxQuota)}</td>
                  <td className="px-4 py-3 font-mono text-xs tabular-nums">{formatInt(a.policy.maxGasPerTx)}</td>
                  <td className="px-4 py-3 font-mono text-xs tabular-nums">{formatGwei(a.policy.maxFeePerGas ?? 0n)}</td>
                  <td className="px-4 py-3 font-mono text-xs tabular-nums">{formatEther(a.policy.dailyReimbursementCap ?? 0n)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
