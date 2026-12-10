import { useState } from 'react'
import { useAccount } from 'wagmi'
import { encodeFunctionData, isAddress, parseEventLogs, parseEther } from 'viem'
import { sponsorRegistryAbi, sponsorVaultAbi } from '@qms/abi'
import AccessControl from '@/components/AccessControl'
import PolicyForm from '@/components/PolicyForm'
import { AddressLink, Badge, Card, Field, Notice, SectionTitle, Stat, TxStatus } from '@/components/ui'
import { useSponsorTx } from '@/hooks/useSponsorTx'
import { useAllApps, useAppView, useHealth } from '@/hooks/useRelayer'
import { api } from '@/lib/api'
import { DEFAULT_APP_ID, contracts, contractsConfigured } from '@/lib/env'
import { formatInt, formatQms } from '@/lib/format'
import { localTx } from '@/lib/tx'
import { useQueryClient } from '@tanstack/react-query'

const STORE_KEY = 'qms-gs:app-id'

function Usage({ label, used, limit }: { label: string; used: string; limit: string }) {
  const pct = Number(limit) > 0 ? Math.min(100, (Number(used) / Number(limit)) * 100) : 0
  return (
    <div>
      <div className="flex justify-between font-mono text-[11px] uppercase tracking-wider text-mute">
        <span>{label}</span>
        <span className="tabular-nums text-paper/80">{formatInt(used)} / {formatInt(limit)}</span>
      </div>
      <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-ink"><div className="h-full rounded-full bg-lime" style={{ width: `${pct}%` }} /></div>
    </div>
  )
}

export default function SponsorConsole() {
  const { address } = useAccount()
  const qc = useQueryClient()
  const [appId, setAppId] = useState(() => localStorage.getItem(STORE_KEY) ?? DEFAULT_APP_ID)
  const [name, setName] = useState('')
  const [deposit, setDeposit] = useState('1')
  const [withdraw, setWithdraw] = useState('')
  const reg = useSponsorTx()
  const dep = useSponsorTx()
  const act = useSponsorTx()
  const upd = useSponsorTx()
  const wd = useSponsorTx()
  const app = useAppView(appId)
  const health = useHealth()
  const { apps } = useAllApps()
  const mine = apps.filter((a) => address && a.sponsor.toLowerCase() === address.toLowerCase())
  const isSponsor = Boolean(app.data && address && app.data.sponsor.toLowerCase() === address.toLowerCase())
  const refresh = () => void qc.invalidateQueries()
  const select = (id: string) => {
    setAppId(id)
    localStorage.setItem(STORE_KEY, id)
  }

  if (!contractsConfigured) {
    return <Notice tone="warn" title="Contracts not configured">The Sponsor Console needs the deployed contract addresses. Set the VITE_*_ADDRESS variables first.</Notice>
  }

  return (
    <div className="page-shell page-sponsorconsole space-y-8">
      <SectionTitle eyebrow="Sponsor Console" title="Fund once. Set the rules. Activate." />
      {!address && <Notice tone="warn" title="Connect your sponsor wallet">Registering, funding and configuring an application are transactions signed by your wallet. The relayer never holds sponsor keys.</Notice>}

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <h3 className="font-display text-lg font-semibold">1. Register application</h3>
          <p className="mb-5 mt-1 text-sm text-mute">Registers an inactive application owned by your wallet, with its initial policy. You activate it after funding.</p>
          <div className="mb-4"><Field label="Application name"><input className="input" maxLength={64} value={name} onChange={(e) => setName(e.target.value)} placeholder="My dApp" /></Field></div>
          <PolicyForm
            submitLabel="Register Application"
            busy={reg.busy || !address || name.trim().length === 0}
            onSubmit={(policy) => {
              void (async () => {
                const receipt = await reg.run('Application registration', (from) => api.prepareRegister({ name: name.trim(), sponsor: from, policy }))
                if (!receipt) return
                const logs = parseEventLogs({ abi: sponsorRegistryAbi, eventName: 'AppRegistered', logs: receipt.logs })
                const id = logs[0]?.args.appId
                if (id !== undefined) select(id.toString())
                refresh()
              })()
            }}
          />
          <TxStatus state={reg.state} />
        </Card>

        <div className="space-y-6">
          <Card>
            <h3 className="font-display text-lg font-semibold">Select application</h3>
            <div className="mt-4 flex gap-3">
              <input className="input font-mono" inputMode="numeric" placeholder="Application ID" value={appId} onChange={(e) => select(e.target.value.replace(/\D/g, ''))} />
            </div>
            {mine.length > 0 && (
              <div className="mt-3 flex flex-wrap gap-2">
                {mine.map((a) => (
                  <button key={a.id.toString()} onClick={() => select(a.id.toString())} className="rounded-sm border border-line px-2.5 py-1.5 font-mono text-xs hover:border-lime/50">#{a.id.toString()} {a.name}</button>
                ))}
              </div>
            )}
            {app.isError && appId && <p className="mt-3 text-sm text-danger">Could not load this application. {health.isError ? 'The relayer API is offline.' : 'It may not exist.'}</p>}
          </Card>

          {app.data && (
            <Card>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="label">Application ID</p>
                  <p className="font-display text-2xl font-semibold tabular-nums">#{app.data.appId} <span className="text-mute">{app.data.name}</span></p>
                </div>
                <Badge tone={app.data.active ? 'lime' : 'volt'}>{app.data.active ? 'Sponsorship active' : app.data.configuredActive ? 'Expired' : 'Paused / not activated'}</Badge>
              </div>
              <p className="mt-3 text-sm text-mute">Sponsor wallet <AddressLink address={app.data.sponsor} /></p>
              <div className="mt-4 grid grid-cols-3 gap-3">
                <Stat label="Available" value={formatQms(app.data.vault.availableWei)} sub="QMS" tone="lime" />
                <Stat label="Reserved" value={formatQms(app.data.vault.reservedWei)} sub="QMS in flight" />
                <Stat label="Deposited" value={formatQms(app.data.vault.balanceWei)} sub="QMS" />
              </div>
              <div className="mt-5 space-y-3">
                <Usage label="Tx today" used={app.data.today.appTx} limit={app.data.policy.dailyTxQuota} />
                <Usage label="Gas units today" used={app.data.today.gasUnits} limit={app.data.policy.dailyGasQuota} />
              </div>
              {!app.data.relayer.authorized && (
                <div role="alert" className="mt-5 rounded-lg border-2 border-danger bg-danger/10 p-4 shadow-[3px_4px_0_rgba(181,61,54,.12)]">
                  <p className="font-mono text-xs font-bold uppercase tracking-[0.12em] text-danger">Relayer not authorized</p>
                  <p className="mt-1 text-sm font-medium text-ink">Sponsored requests are blocked until you authorize this relayer.</p>
                  <p className="mt-2 text-xs text-ink/75">Authorize relayer <span className="break-all font-mono">{app.data.relayer.address}</span> in the Access Control section below.</p>
                </div>
              )}
              {!isSponsor && address && <div className="mt-4"><Notice tone="warn">Connected wallet is not this application's sponsor. Management transactions will revert.</Notice></div>}
            </Card>
          )}
        </div>
      </div>

      {app.data && (
        <>
          <div className="grid gap-6 lg:grid-cols-3">
            <Card>
              <h3 className="font-display text-lg font-semibold">Deposit QMS</h3>
              <div className="mt-4"><Field label="Amount (QMS)"><input className="input" inputMode="decimal" value={deposit} onChange={(e) => setDeposit(e.target.value)} /></Field></div>
              <button
                className="btn-primary mt-4" disabled={dep.busy || !address}
                onClick={() => void dep.run('Deposit', (from) => {
                  let wei: bigint
                  try { wei = parseEther(deposit) } catch { return Promise.reject(new Error('Enter a valid amount.')) }
                  return api.prepareDeposit(app.data.appId, { amountWei: wei.toString(), from }).then((r) => r)
                }).then(refresh)}
              >Deposit QMS</button>
              <TxStatus state={dep.state} />
            </Card>
            <Card>
              <h3 className="font-display text-lg font-semibold">Activate or pause</h3>
              <p className="mt-1 text-sm text-mute text-pretty">Pausing stops new sponsored requests immediately. Funds stay in the vault.</p>
              <div className="mt-4 flex flex-wrap gap-3">
                <button className="btn-primary" disabled={act.busy || !address} onClick={() => void act.run('Activation', (from) => api.prepareActivate(app.data.appId, { active: true, from })).then(refresh)}>Activate Sponsorship</button>
                <button className="btn-ghost" disabled={act.busy || !address} onClick={() => void act.run('Pause', (from) => api.prepareActivate(app.data.appId, { active: false, from })).then(refresh)}>Pause Sponsorship</button>
              </div>
              <TxStatus state={act.state} />
            </Card>
            <Card>
              <h3 className="font-display text-lg font-semibold">Withdraw unused funds</h3>
              <p className="mt-1 text-sm text-mute text-pretty">Only the available balance can leave. Reserved funds are locked until settlement.</p>
              <div className="mt-3"><Field label={`Amount (max ${formatQms(app.data.vault.availableWei)} QMS)`}><input className="input" inputMode="decimal" value={withdraw} onChange={(e) => setWithdraw(e.target.value)} /></Field></div>
              <button
                className="btn-ghost mt-4" disabled={wd.busy || !address || !contracts.vault}
                onClick={() => void wd.run('Withdrawal', (from) => {
                  if (!isAddress(from) || !contracts.vault) return Promise.reject(new Error('Wallet unavailable.'))
                  let wei: bigint
                  try { wei = parseEther(withdraw) } catch { return Promise.reject(new Error('Enter a valid amount.')) }
                  return localTx(contracts.vault, encodeFunctionData({ abi: sponsorVaultAbi, functionName: 'withdraw', args: [BigInt(app.data.appId), wei, from] }))()
                }).then(refresh)}
              >Withdraw to my wallet</button>
              <TxStatus state={wd.state} />
            </Card>
          </div>

          <Card>
            <h3 className="font-display text-lg font-semibold">Configure / update policy</h3>
            <p className="mb-5 mt-1 text-sm text-mute">Quotas are enforced by the QuotaGuard contract on UTC daily buckets. Changes apply to the next request.</p>
            <PolicyForm
              key={`${app.data.appId}-${app.data.policy.dailyTxQuota}-${app.data.policy.maxFeePerGas}`}
              initial={app.data.policy}
              submitLabel="Update Policy"
              busy={upd.busy || !address}
              onSubmit={(policy) => void upd.run('Policy update', (from) => api.preparePolicy(app.data.appId, { policy, from })).then(refresh)}
            />
            <TxStatus state={upd.state} />
          </Card>

          <AccessControl appId={BigInt(app.data.appId)} relayerAddress={app.data.relayer.address} />
        </>
      )}
    </div>
  )
}
