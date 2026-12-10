import { useEffect, useMemo, useState } from 'react'
import { useAccount, useBalance, useReadContract, useWalletClient } from 'wagmi'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { createEncryptedBrowserSessionStore, createQMSGasStation, QMSGasStationError, gaslessCounterAbi, type RelayRecord } from '@qms/gas-station'
import TxTable from '@/components/TxTable'
import { AddressLink, Badge, Card, Field, Notice, SectionTitle, Stat, StatusPill, TxLink } from '@/components/ui'
import { useQuota, useRelays } from '@/hooks/useRelayer'
import { DEFAULT_APP_ID, QMS_CHAIN_ID, QMS_EXPLORER_URL, QMS_RPC_URL, RELAYER_URL, contracts, contractsConfigured } from '@/lib/env'
import { formatCountdown, formatInt, formatQms, formatQmsPrecise } from '@/lib/format'

const STORE_KEY = 'qms-gs:playground-app'

export default function Playground() {
  const { address } = useAccount()
  const { data: wallet } = useWalletClient({ chainId: QMS_CHAIN_ID })
  const qc = useQueryClient()
  const [appId, setAppId] = useState(() => localStorage.getItem(STORE_KEY) ?? DEFAULT_APP_ID)
  const [ttl, setTtl] = useState('3600')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [last, setLast] = useState<RelayRecord | null>(null)
  const [demoLog, setDemoLog] = useState<string[]>([])
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000))

  useEffect(() => {
    const t = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000)
    return () => clearInterval(t)
  }, [])

  const counter = contracts.counter
  const validApp = /^\d+$/.test(appId)
  const gs = useMemo(() => {
    if (!validApp || !contracts.forwarder || !contracts.sessionManager || !counter) return null
    return createQMSGasStation({
      chainId: QMS_CHAIN_ID,
      appId,
      relayerUrl: RELAYER_URL,
      rpcUrl: QMS_RPC_URL,
      explorerUrl: QMS_EXPLORER_URL,
      contracts: { forwarder: contracts.forwarder, sessionManager: contracts.sessionManager },
      abis: { [counter.toLowerCase()]: gaslessCounterAbi },
      sessionStore: createEncryptedBrowserSessionStore(),
    })
  }, [appId, validApp, counter])

  const session = useQuery({
    queryKey: ['session', appId, address],
    queryFn: () => (gs && address ? gs.getSessionStatus(address) : null),
    enabled: Boolean(gs && address),
    refetchInterval: 5000,
    retry: false,
  })
  const quota = useQuota(validApp ? appId : undefined, address)
  const relays = useRelays({ appId: validApp ? appId : undefined, user: address, limit: 20 })
  const balance = useBalance({ address, chainId: QMS_CHAIN_ID })
  const value = useReadContract({ chainId: QMS_CHAIN_ID, address: counter ?? undefined, abi: gaslessCounterAbi, functionName: 'value', query: { enabled: Boolean(counter), refetchInterval: 4000 } })
  const refresh = () => void qc.invalidateQueries()

  const guard = async (label: string, fn: () => Promise<void>) => {
    setBusy(label)
    setError(null)
    try {
      await fn()
    } catch (e) {
      if (e instanceof QMSGasStationError) {
        setError(`${e.code}: ${e.message}`)
        if (e.relay) setLast(e.relay)
      } else if (e instanceof Error && /user rejected|denied/i.test(e.message)) {
        setError(null)
      } else {
        setError(e instanceof Error ? (e.message.split('\n')[0] ?? 'Failed') : 'Failed')
      }
    } finally {
      setBusy(null)
      refresh()
    }
  }

  const activate = () => guard('Authorizing session', async () => {
    if (!gs || !wallet || !counter) return
    await gs.activateSession({ wallet: wallet, permissions: [{ contract: counter, functions: ['increment'], abi: gaslessCounterAbi }], expiresIn: Number(ttl), maxCalls: 20 })
  })
  const increment = () => guard('Sponsoring increment', async () => {
    if (!gs || !counter || !address) return
    const r = await gs.execute({ contract: counter, functionName: 'increment', user: address })
    setLast(r.relay)
  })
  const revoke = () => guard('Revoking session', async () => {
    if (!gs || !wallet) return
    await gs.revokeSession({ wallet: wallet })
  })

  const userRemaining = quota.data ? Number(quota.data.remaining.userTx) : null
  const demoReady = userRemaining !== null && userRemaining <= 10 && session.data?.active === true
  const runDemo = () => guard('Quota exhaustion demo', async () => {
    if (!gs || !counter || !address) return
    const log: string[] = []
    setDemoLog(log)
    for (let i = 1; i <= 12; i++) {
      try {
        const r = await gs.execute({ contract: counter, functionName: 'increment', user: address })
        log.push(`#${i} sponsored (${r.relay.status}) ${r.txHash ?? ''}`)
        setDemoLog([...log])
      } catch (e) {
        if (e instanceof QMSGasStationError && e.code === 'QUOTA_EXCEEDED') {
          log.push(`#${i} REJECTED: onchain quota exhausted. The sponsor cap held.`)
          setDemoLog([...log])
          return
        }
        throw e
      }
    }
    log.push('Stopped after 12 requests without hitting the quota.')
    setDemoLog([...log])
  })

  if (!contractsConfigured || !counter) {
    return (
      <div className="page-shell page-playground space-y-6">
        <SectionTitle eyebrow="Gasless Playground" title="Counter demo" />
        <Notice tone="warn" title="Not configured">The playground needs the deployed protocol contracts and the example counter (VITE_GASLESS_COUNTER_ADDRESS). Nothing is simulated while they are missing.</Notice>
      </div>
    )
  }

  const s = session.data
  const secondsLeft = s?.expiresAt ? s.expiresAt - now : 0
  const zeroQms = balance.data ? balance.data.value === 0n : null

  return (
    <div className="space-y-8">
      <SectionTitle eyebrow="Gasless Playground" title="Authorize once. Increment without gas." />
      <div className="grid gap-6 lg:grid-cols-[1.1fr_1fr]">
        <Card>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Application ID" hint="Register and fund one in the Sponsor Console. Authorize this app's relayer and allow increment().">
              <input className="input font-mono" inputMode="numeric" value={appId} onChange={(e) => { const v = e.target.value.replace(/\D/g, ''); setAppId(v); localStorage.setItem(STORE_KEY, v) }} />
            </Field>
            <Field label="Session length">
              <select className="input" value={ttl} onChange={(e) => setTtl(e.target.value)}>
                <option value="900">15 minutes</option>
                <option value="3600">1 hour</option>
                <option value="86400">24 hours</option>
              </select>
            </Field>
          </div>
          <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Stat label="Counter" value={value.data !== undefined ? formatInt(value.data) : '–'} tone="lime" />
            <Stat label="Your QMS" value={balance.data ? formatQms(balance.data.value) : '–'} sub={zeroQms ? 'zero is fine' : undefined} />
            <Stat label="User quota left" value={quota.data ? formatInt(quota.data.remaining.userTx) : '–'} sub="tx today" />
            <Stat label="App quota left" value={quota.data ? formatInt(quota.data.remaining.appTx) : '–'} sub="tx today" />
          </div>
          <div className="mt-6 flex flex-wrap gap-3">
            {!s?.active ? (
              <button className="btn-primary" disabled={!address || !wallet || !validApp || busy !== null} onClick={() => void activate()}>
                {busy === 'Authorizing session' ? 'Confirm in wallet…' : 'Authorize session (one signature)'}
              </button>
            ) : (
              <>
                <button className="btn-primary" disabled={busy !== null} onClick={() => void increment()}>{busy === 'Sponsoring increment' ? 'Relaying…' : 'Increment counter'}</button>
                <button className="btn-ghost" disabled={busy !== null} onClick={() => void revoke()}>Revoke session</button>
              </>
            )}
          </div>
          {!address && <p className="mt-3 text-sm text-mute">Connect a wallet to begin.</p>}
          {error && <p className="mt-4 text-sm text-danger text-pretty">{error}</p>}
          {busy && busy !== 'Authorizing session' && <p className="mt-3 text-sm text-mute">{busy}… waiting for the transaction to be mined. The result below is read from the relayer and the chain.</p>}
        </Card>

        <Card>
          <div className="flex items-center justify-between">
            <h3 className="font-display text-lg font-semibold">Session status</h3>
            <Badge tone={s?.active ? 'lime' : s?.revoked ? 'danger' : 'mute'}>{s?.active ? 'Active' : s?.revoked ? 'Revoked' : s?.hasLocalKey ? 'Expired / exhausted' : 'No session'}</Badge>
          </div>
          <dl className="mt-4 space-y-3 text-sm">
            <div className="flex justify-between"><dt className="text-mute">Expires in</dt><dd className="font-mono tabular-nums">{s?.active ? formatCountdown(secondsLeft) : '–'}</dd></div>
            <div className="flex justify-between"><dt className="text-mute">Calls used</dt><dd className="font-mono tabular-nums">{s?.hasLocalKey ? `${s.callsUsed} / ${s.maxCalls}` : '–'}</dd></div>
            <div className="flex justify-between"><dt className="text-mute">Allowed</dt><dd className="font-mono text-xs">increment() on <AddressLink address={counter} /></dd></div>
          </dl>
          <p className="mt-4 text-xs text-mute text-pretty">The session key was generated in this browser and is stored encrypted. It can only call increment() on the counter. It cannot move funds or change any policy, and you can revoke it at any time.</p>
        </Card>
      </div>

      {last && (
        <Card>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h3 className="font-display text-lg font-semibold">Last request</h3>
            <StatusPill status={last.status} />
          </div>
          <dl className="mt-4 grid gap-4 text-sm sm:grid-cols-2 lg:grid-cols-4">
            <div><dt className="label">Original user</dt><dd className="mt-1"><AddressLink address={last.user} /></dd></div>
            <div><dt className="label">Relayer</dt><dd className="mt-1">{last.relayer ? <AddressLink address={last.relayer} /> : '–'}</dd></div>
            <div><dt className="label">Transaction</dt><dd className="mt-1">{last.txHash ? <TxLink hash={last.txHash} /> : '–'}</dd></div>
            <div><dt className="label">Gas paid by relayer</dt><dd className="mt-1 font-mono text-xs tabular-nums">{last.relayerCostWei ? `${formatQmsPrecise(last.relayerCostWei)} QMS` : 'pending'}</dd></div>
            <div><dt className="label">Quota consumed</dt><dd className="mt-1 font-mono text-xs tabular-nums">1 tx · {formatInt(last.quotaGasUnits)} gas units</dd></div>
            <div><dt className="label">Reimbursed from vault</dt><dd className="mt-1 font-mono text-xs tabular-nums">{last.reimbursedWei ? `${formatQmsPrecise(last.reimbursedWei)} QMS` : 'pending'}</dd></div>
            {last.rejectionCode && <div className="sm:col-span-2"><dt className="label">Rejected (never sent onchain)</dt><dd className="mt-1 text-danger">{last.rejectionCode}: {last.rejectionMessage}</dd></div>}
            {last.failureMessage && <div className="sm:col-span-2"><dt className="label">Failed onchain</dt><dd className="mt-1 text-danger">{last.failureMessage}</dd></div>}
          </dl>
        </Card>
      )}

      <Card>
        <h3 className="font-display text-lg font-semibold">Controlled quota exhaustion</h3>
        <p className="mt-1 text-sm text-mute text-pretty">Sends sponsored requests until the per-user quota runs out, then shows the rejection. Runs only when 10 or fewer requests remain, so a high quota is never burned by accident. Lower the per-user quota in the Sponsor Console to try it.</p>
        <button className="btn-ghost mt-4" disabled={!demoReady || busy !== null} onClick={() => void runDemo()}>Run exhaustion demo</button>
        {!demoReady && <p className="mt-2 text-xs text-mute">{s?.active ? `Per-user quota remaining: ${userRemaining ?? 'unknown'} (must be 10 or fewer).` : 'Authorize a session first.'}</p>}
        {demoLog.length > 0 && <pre className="mt-4 overflow-x-auto rounded-lg border border-line bg-ink p-4 font-mono text-xs leading-relaxed text-paper/80">{demoLog.join('\n')}</pre>}
      </Card>

      <div>
        <h3 className="mb-4 font-display text-lg font-semibold">Your sponsored transaction history</h3>
        <TxTable relays={relays.data?.relays} loading={relays.isLoading} error={relays.isError} />
      </div>
    </div>
  )
}
