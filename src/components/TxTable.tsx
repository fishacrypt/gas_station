import type { RelayRecord } from '@qms/shared'
import { formatInt, formatQmsPrecise, timeAgo } from '@/lib/format'
import { AddressLink, Empty, StatusPill, TxLink } from './ui'

/** Transaction explorer table. Gas expenditure is what the relayer actually paid (receipt), not an estimate. */
export default function TxTable({ relays, loading, error }: { relays: RelayRecord[] | undefined; loading?: boolean; error?: boolean }) {
  if (error) return <Empty>Relayer API unreachable. Start the relayer (`bun run server`) to see sponsored transactions.</Empty>
  if (loading && !relays) return <Empty>Loading transactions…</Empty>
  if (!relays || relays.length === 0) return <Empty>No sponsored transactions recorded by this relayer yet.</Empty>
  return (
    <div className="overflow-x-auto rounded-lg border border-line">
      <table className="w-full min-w-[860px] text-left text-sm">
        <thead className="bg-surface/70">
          <tr className="label">
            {['Transaction', 'App', 'User', 'Recipient', 'Status', 'Gas paid (QMS)', 'Quota used', 'Time'].map((h) => (
              <th key={h} className="px-4 py-3 font-normal">{h}</th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {relays.map((r) => (
            <tr key={r.id} className="align-top transition-colors hover:bg-surface/50">
              <td className="px-4 py-3">{r.txHash ? <TxLink hash={r.txHash} /> : <span className="font-mono text-xs text-mute">not submitted</span>}</td>
              <td className="px-4 py-3 font-mono text-xs tabular-nums">#{r.appId}</td>
              <td className="px-4 py-3"><AddressLink address={r.user} /></td>
              <td className="px-4 py-3"><AddressLink address={r.recipient} /></td>
              <td className="px-4 py-3">
                <StatusPill status={r.status} />
                {r.rejectionCode && <p className="mt-1 max-w-[220px] text-xs text-mute">{r.rejectionCode}</p>}
                {r.failureKind && <p className="mt-1 max-w-[220px] text-xs text-mute">{r.failureKind === 'TX_REVERTED' ? 'Transaction reverted' : 'Sponsored call reverted'}</p>}
              </td>
              <td className="px-4 py-3 font-mono text-xs tabular-nums">{formatQmsPrecise(r.relayerCostWei)}</td>
              <td className="px-4 py-3 font-mono text-xs tabular-nums">
                {r.reimbursedWei !== null ? `1 tx · ${formatInt(r.quotaGasUnits)} gas` : '–'}
              </td>
              <td className="px-4 py-3 text-xs text-mute">{timeAgo(r.createdAt)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
