import { useState } from 'react'
import { ERROR_CODES } from '@qms/shared'
import { gaslessCounterAbi, qmsForwarderAbi, quotaGuardAbi, sessionManagerAbi, sponsorRegistryAbi, sponsorVaultAbi } from '@qms/abi'
import CodeBlock from '@/components/CodeBlock'
import { AddressLink, Badge, Card, Notice, SectionTitle } from '@/components/ui'
import { DEFAULT_APP_ID, QMS_CHAIN_ID, contracts } from '@/lib/env'

const QUICKSTART = `import { createQMSGasStation, createEncryptedBrowserSessionStore } from '@qms/gas-station'
import { counterAbi } from './abi'

const gasStation = createQMSGasStation({
  chainId: ${QMS_CHAIN_ID},
  appId: '${DEFAULT_APP_ID || 'YOUR_APP_ID'}',
  relayerUrl: 'https://YOUR_RELAYER_URL',
  abis: { [COUNTER_ADDRESS.toLowerCase()]: counterAbi },
  sessionStore: createEncryptedBrowserSessionStore(),
})

// One wallet signature. The session key is generated in the browser.
await gasStation.activateSession({
  wallet, // a viem WalletClient (wagmi: useWalletClient())
  permissions: [{ contract: COUNTER_ADDRESS, functions: ['increment'], abi: counterAbi }],
  expiresIn: 86400,
  maxCalls: 20,
})

// No wallet prompt, no QMS in the user's wallet.
const result = await gasStation.execute({
  contract: COUNTER_ADDRESS,
  functionName: 'increment',
  args: [],
})
console.log(result.relay.status, result.explorerUrl)`

const RECIPIENT = `// Your contract only needs to trust the QMSForwarder and read the sender through ERC-2771.
import {ERC2771Context} from "@openzeppelin/contracts/metatx/ERC2771Context.sol";

contract MyApp is ERC2771Context {
    constructor(address forwarder) ERC2771Context(forwarder) {}

    function doThing() external {
        address user = _msgSender(); // the original user, not the relayer
    }
}`

const ENDPOINTS: [string, string, string][] = [
  ['POST', '/api/apps', 'Build and dry-run a registerApp transaction for the sponsor wallet to sign'],
  ['GET', '/api/apps/:id', 'Application, policy, vault balances and today\'s usage (from chain)'],
  ['POST', '/api/apps/:id/deposit', 'Build a deposit transaction ({ amountQms | amountWei, from })'],
  ['POST', '/api/apps/:id/activate', 'Build an activate or pause transaction ({ active, from })'],
  ['PUT', '/api/apps/:id/policy', 'Build a policy update transaction ({ policy, from })'],
  ['POST', '/api/sessions', 'Submit a user-signed session authorization (relayer pays the registration gas)'],
  ['DELETE', '/api/sessions/:user::sessionKey', 'Submit a user-signed revocation ({ deadline, signature })'],
  ['POST', '/api/relay', 'Validate, simulate and submit a signed ForwardRequest. Idempotency-Key header supported'],
  ['GET', '/api/relay/:id', 'Status of one request: RECEIVED to FINALIZED, REJECTED or EXECUTION_FAILED'],
  ['GET', '/api/apps/:id/usage', 'Relayer-recorded totals plus today\'s onchain usage'],
  ['GET', '/api/apps/:id/quota?user=0x…', 'Remaining onchain quota for the current UTC day'],
  ['GET', '/api/health', 'RPC, relayer wallet balance, database and contract addresses'],
]

const ABIS = {
  SponsorRegistry: sponsorRegistryAbi,
  SponsorVault: sponsorVaultAbi,
  QuotaGuard: quotaGuardAbi,
  QMSForwarder: qmsForwarderAbi,
  SessionManager: sessionManagerAbi,
  GaslessCounter: gaslessCounterAbi,
} as const

export default function DeveloperPortal() {
  const [abiName, setAbiName] = useState<keyof typeof ABIS>('QMSForwarder')
  const rows: [string, `0x${string}` | null][] = [
    ['SponsorRegistry', contracts.registry],
    ['SponsorVault', contracts.vault],
    ['QuotaGuard', contracts.quotaGuard],
    ['QMSForwarder', contracts.forwarder],
    ['SessionManager', contracts.sessionManager],
    ['GaslessCounter (example)', contracts.counter],
  ]
  return (
    <div className="page-shell page-developerportal space-y-12">
      <SectionTitle eyebrow="Developer Portal" title="Integrate gasless in an afternoon" />

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <p className="label">Your application ID</p>
          <p className="mt-2 font-display text-3xl font-semibold tabular-nums">{DEFAULT_APP_ID ? `#${DEFAULT_APP_ID}` : 'not set'}</p>
          <p className="mt-2 text-sm text-mute text-pretty">Register an application in the Sponsor Console to get an ID, then pass it as <span className="font-mono">appId</span>. Set VITE_QMS_APP_ID to show it here.</p>
        </Card>
        <Card>
          <p className="label">Install the SDK</p>
          <div className="mt-3"><CodeBlock title="shell" code={'bun add @qms/gas-station viem'} /></div>
          <p className="mt-3 text-xs text-mute text-pretty">The SDK lives in this repository at <span className="font-mono">packages/sdk</span> and has not been published to a registry. Build it with <span className="font-mono">bun run sdk:build</span> or import it through the workspace.</p>
        </Card>
      </div>

      <section className="space-y-4">
        <h3 className="font-display text-xl font-semibold">Quick start</h3>
        <CodeBlock title="app.ts" code={QUICKSTART} />
        <p className="text-sm text-mute text-pretty">Function names need an ABI to resolve selectors. You can also pass a signature such as <span className="font-mono">"increment()"</span> or a raw 4-byte selector. Requests from one SDK instance are sent one at a time because user nonces are sequential.</p>
        <CodeBlock title="MyApp.sol" code={RECIPIENT} />
      </section>

      <section className="space-y-4">
        <h3 className="font-display text-xl font-semibold">Session authorization</h3>
        <ol className="list-decimal space-y-2 pl-5 text-sm text-mute text-pretty">
          <li>The SDK generates a session key pair in the browser. The private key never leaves it and is stored encrypted.</li>
          <li>The user signs one EIP-712 <span className="font-mono">SessionAuthorization</span> binding the session key to your application, the allowed contract and function pairs, an expiry and a call limit.</li>
          <li>The relayer submits it to the SessionManager, which verifies the user's signature itself. The relayer cannot widen the permissions.</li>
          <li>Each later request is signed by the session key. The forwarder checks the session onchain, consumes one call and enforces the sponsor's quotas.</li>
          <li>The user revokes at any time with one signature. A session key can never withdraw funds, change policy, change ownership or call anything outside its list.</li>
        </ol>
      </section>

      <section className="space-y-4">
        <h3 className="font-display text-xl font-semibold">REST API</h3>
        <div className="overflow-x-auto rounded-lg border border-line">
          <table className="w-full min-w-[640px] text-left text-sm">
            <tbody className="divide-y divide-line">
              {ENDPOINTS.map(([m, p, d]) => (
                <tr key={m + p}><td className="px-4 py-3"><Badge tone={m === 'GET' ? 'mute' : 'lime'}>{m}</Badge></td><td className="px-4 py-3 font-mono text-xs">{p}</td><td className="px-4 py-3 text-mute">{d}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
        <Notice>The relayer never holds sponsor keys. Sponsor endpoints return an unsigned transaction (dry-run when you pass <span className="font-mono">from</span>) for the sponsor's wallet to sign.</Notice>
      </section>

      <section className="space-y-4">
        <h3 className="font-display text-xl font-semibold">Contract addresses</h3>
        <div className="overflow-x-auto rounded-lg border border-line">
          <table className="w-full text-left text-sm">
            <tbody className="divide-y divide-line">
              {rows.map(([n, a]) => (
                <tr key={n}><td className="px-4 py-3">{n}</td><td className="px-4 py-3">{a ? <AddressLink address={a} /> : <span className="text-mute">not configured</span>}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="space-y-4">
        <h3 className="font-display text-xl font-semibold">ABI reference</h3>
        <div className="flex flex-wrap gap-2">
          {(Object.keys(ABIS) as (keyof typeof ABIS)[]).map((n) => (
            <button key={n} onClick={() => setAbiName(n)} className={`rounded-sm border px-3 py-2 font-mono text-xs ${n === abiName ? 'border-lime text-lime' : 'border-line text-mute'}`}>{n}</button>
          ))}
        </div>
        <CodeBlock title={`${abiName}.json`} code={JSON.stringify(ABIS[abiName], null, 2)} />
      </section>

      <section className="space-y-4">
        <h3 className="font-display text-xl font-semibold">Execution modes</h3>
        <div className="grid gap-3 md:grid-cols-3">
          <Card><Badge>Live</Badge><p className="mt-3 font-semibold">ERC-2771 trusted forwarder</p><p className="mt-1 text-sm text-mute">Implemented, tested on a local chain and in Foundry.</p></Card>
          <Card><Badge tone="mute">Planned</Badge><p className="mt-3 font-semibold">ERC-4337 sponsorship</p><p className="mt-1 text-sm text-mute">Not implemented. Needs a bundler and EntryPoint on QMS.</p></Card>
          <Card><Badge tone="volt">Experimental / planned</Badge><p className="mt-3 font-semibold">EIP-7702 delegation</p><p className="mt-1 text-sm text-mute">Not implemented. QMS support for type-4 transactions is unverified.</p></Card>
        </div>
      </section>

      <section className="space-y-4">
        <h3 className="font-display text-xl font-semibold">Error codes</h3>
        <div className="overflow-x-auto rounded-lg border border-line">
          <table className="w-full min-w-[560px] text-left text-sm">
            <tbody className="divide-y divide-line">
              {Object.entries(ERROR_CODES).map(([c, m]) => (
                <tr key={c}><td className="px-4 py-2.5 font-mono text-xs text-lime">{c}</td><td className="px-4 py-2.5 text-mute">{m}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="text-sm text-mute text-pretty">A <span className="font-mono">REJECTED</span> request never reached the chain and cost nothing. <span className="font-mono">EXECUTION_FAILED</span> means a transaction was mined and either reverted or the sponsored call reverted inside your contract.</p>
      </section>
    </div>
  )
}
