import { useState } from 'react'
import { encodeFunctionData, isAddress, toFunctionSelector, type Address, type Hex } from 'viem'
import { useReadContract } from 'wagmi'
import { sponsorRegistryAbi } from '@qms/abi'
import { useSponsorTx } from '@/hooks/useSponsorTx'
import { QMS_CHAIN_ID, contracts } from '@/lib/env'
import { localTx } from '@/lib/tx'
import { Card, Field, TxStatus } from './ui'

function toSelector(input: string): Hex | null {
  const v = input.trim()
  if (/^0x[0-9a-fA-F]{8}$/.test(v)) return v as Hex
  if (/^[A-Za-z_]\w*\(.*\)$/.test(v)) return toFunctionSelector(v)
  return null
}

/** Allowed contracts, function selectors and relayers for one application. Every change is a sponsor-signed transaction. */
export default function AccessControl({ appId, relayerAddress }: { appId: bigint; relayerAddress?: Address }) {
  const registry = contracts.registry
  const tx = useSponsorTx()
  const [target, setTarget] = useState('')
  const [fn, setFn] = useState('')
  const [relayer, setRelayer] = useState(relayerAddress ?? '')
  const [problem, setProblem] = useState<string | null>(null)

  const selector = toSelector(fn)
  const targetOk = isAddress(target)
  const check = useReadContract({
    chainId: QMS_CHAIN_ID,
    address: registry ?? undefined,
    abi: sponsorRegistryAbi,
    functionName: 'isCallAllowed',
    args: targetOk && selector ? [appId, target, selector] : undefined,
    query: { enabled: Boolean(registry) && targetOk && selector !== null },
  })

  if (!registry) return null
  const send = (label: string, data: Hex) => void tx.run(label, localTx(registry, data))

  const allow = (allowed: boolean) => {
    if (!targetOk) return setProblem('Enter a valid contract address.')
    if (selector === null) return setProblem('Enter a function signature like increment() or a 4-byte selector.')
    setProblem(null)
    // A call is allowed only when both the contract and the selector are allowed, so enabling sets both.
    void (async () => {
      const a = await tx.run(allowed ? 'Allow function' : 'Block function', localTx(registry, encodeFunctionData({ abi: sponsorRegistryAbi, functionName: 'setSelector', args: [appId, target, selector, allowed] })))
      if (a && allowed) await tx.run('Allow contract', localTx(registry, encodeFunctionData({ abi: sponsorRegistryAbi, functionName: 'setTarget', args: [appId, target, true] })))
    })()
  }

  return (
    <Card>
      <h3 className="font-display text-lg font-semibold">Allowed contracts, functions and relayers</h3>
      <p className="mt-1 text-sm text-mute text-pretty">Only calls to an allowed contract and function are sponsored. The forwarder re-checks this onchain for every request.</p>
      <div className="mt-5 grid gap-4 sm:grid-cols-2">
        <Field label="Contract address"><input className="input font-mono" placeholder="0x…" value={target} onChange={(e) => setTarget(e.target.value)} /></Field>
        <Field label="Function" hint={selector ? `Selector ${selector}` : 'e.g. increment() or 0xd09de08a'}><input className="input font-mono" placeholder="increment()" value={fn} onChange={(e) => setFn(e.target.value)} /></Field>
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <button className="btn-primary" disabled={tx.busy} onClick={() => allow(true)}>Allow function</button>
        <button className="btn-ghost" disabled={tx.busy} onClick={() => allow(false)}>Block function</button>
        {targetOk && selector && (
          <span className="font-mono text-xs text-mute">
            currently: {check.isLoading ? 'checking…' : check.data ? <span className="text-lime">allowed</span> : <span className="text-danger">not allowed</span>}
          </span>
        )}
      </div>
      <div className="mt-6 border-t border-line pt-5">
        <Field label="Relayer address" hint="The relayer wallet must be authorized by you before it can submit this application's requests.">
          <input className="input font-mono" placeholder="0x…" value={relayer} onChange={(e) => setRelayer(e.target.value)} />
        </Field>
        <div className="mt-3 flex flex-wrap gap-3">
          <button className="btn-primary" disabled={tx.busy || !isAddress(relayer)} onClick={() => isAddress(relayer) && send('Authorize relayer', encodeFunctionData({ abi: sponsorRegistryAbi, functionName: 'setRelayer', args: [appId, relayer, true] }))}>Authorize relayer</button>
          <button className="btn-ghost" disabled={tx.busy || !isAddress(relayer)} onClick={() => isAddress(relayer) && send('Revoke relayer', encodeFunctionData({ abi: sponsorRegistryAbi, functionName: 'setRelayer', args: [appId, relayer, false] }))}>Revoke relayer</button>
        </div>
      </div>
      {problem && <p className="mt-3 text-sm text-danger">{problem}</p>}
      <TxStatus state={tx.state} />
    </Card>
  )
}
