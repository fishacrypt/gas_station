import { Card, Notice, SectionTitle } from '@/components/ui'

const SECTIONS: { title: string; body: string[] }[] = [
  {
    title: 'How a sponsored request runs',
    body: [
      'The user (or their session key) signs an EIP-712 ForwardRequest bound to the application, user, recipient, value, gas limit, fee cap, nonce, deadline and calldata.',
      'The relayer validates it, simulates it, and submits it to the QMSForwarder, paying the network fee from its own wallet.',
      'The forwarder checks the signature, nonce, relayer authorization, allowed contract and function, and fee and gas caps. QuotaGuard then charges the application quota, the user quota, the gas-unit quota (at the signed gas limit) and the reimbursement cap, all in the same transaction. The vault reserves funds first.',
      'The forwarder calls your contract with the original user appended (ERC-2771), measures the gas used, settles the vault and credits the relayer.',
    ],
  },
  {
    title: 'What is enforced onchain',
    body: [
      'Signature validity, replay protection (sequential nonces), deadlines, chain-specific domain separation.',
      'Per-application and per-user daily quotas on UTC buckets, a gas-unit quota and a daily reimbursement cap. A fully authorized relayer cannot exceed them.',
      'Sponsor isolation: an application can only ever spend its own deposits. Reserved funds cannot be withdrawn.',
      'Session limits: expiry, call count, exact contract and function pairs, no native value, revocable by the user.',
    ],
  },
  {
    title: 'What is not trustless',
    body: [
      'Reimbursement is an onchain upper-bounded estimate (measured gas plus a fixed overhead), not the exact receipt cost. The relayer reconciles it against receipts offline. Expect small over and under payments per request.',
      'The relayer decides whether and when to submit. It cannot spend sponsor funds beyond the quotas, but it can censor requests.',
      'Per-user quotas apply per wallet address. Someone with many wallets can use many per-user allowances, so the application-wide quota and reimbursement cap are your real ceiling.',
      'A failed sponsored call still consumes quota and is reimbursed, because the relayer already paid for it. The relayer simulates first and refuses calls that would fail.',
    ],
  },
  {
    title: 'Status of ERC-4337 and EIP-7702',
    body: [
      'ERC-4337 smart-account sponsorship and EIP-7702 delegated execution are planned and not implemented. The registry, vault and quota contracts are designed to be reused by those adapters.',
    ],
  },
]

export default function Docs() {
  return (
    <div className="page-shell page-docs space-y-8">
      <SectionTitle eyebrow="Documentation" title="Architecture and security in brief" />
      <Notice>Full documents live in the repository under <span className="font-mono">docs/</span>: architecture, security, integration, API and deployment.</Notice>
      <div className="grid gap-6 lg:grid-cols-2">
        {SECTIONS.map((s) => (
          <Card key={s.title}>
            <h3 className="font-display text-lg font-semibold">{s.title}</h3>
            <ul className="mt-3 space-y-3 text-sm text-mute">
              {s.body.map((b) => <li key={b} className="text-pretty">{b}</li>)}
            </ul>
          </Card>
        ))}
      </div>
    </div>
  )
}
