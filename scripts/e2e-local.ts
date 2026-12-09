/**
 * Local end-to-end acceptance run. Starts anvil (chain id 19480), deploys the protocol, starts the relayer,
 * then drives the real flow through the REST API and the SDK. Nothing is mocked; this never touches a live network.
 *
 *   bun run e2e:local
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  createPublicClient, createWalletClient, encodeFunctionData, http, parseAbiItem, toFunctionSelector, zeroAddress,
  type Abi, type Address, type Hex,
} from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { gaslessCounterAbi, qmsForwarderAbi, quotaGuardAbi, sessionManagerAbi, sponsorRegistryAbi, sponsorVaultAbi } from '@qms/abi'
import { createMemorySessionStore, createQMSGasStation, QMSGasStationError } from '@qms/gas-station'
import {
  forwardRequestTypes, forwarderDomain, makeQmsChain, toForwarderStruct, type ForwardRequest, type RelayRecord,
} from '@qms/shared'

const CHAIN_ID = 19480
const RPC = 'http://127.0.0.1:8545'
const RELAYER_URL = 'http://127.0.0.1:8799'
const ANVIL_KEYS = [
  '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80', // deployer / owner
  '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d', // sponsor
] as const

const chain = makeQmsChain({ chainId: CHAIN_ID, rpcUrl: RPC })
const pub = createPublicClient({ chain, transport: http(RPC) })
const children: ChildProcess[] = []
let failures = 0

function check(name: string, ok: boolean, detail = ''): void {
  if (!ok) failures += 1
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`)
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function waitFor(fn: () => Promise<boolean>, what: string, tries = 60): Promise<void> {
  for (let i = 0; i < tries; i++) {
    try { if (await fn()) return } catch { /* retry */ }
    await sleep(500)
  }
  throw new Error(`Timed out waiting for ${what}`)
}

async function rpc(method: string, params: unknown[]): Promise<unknown> {
  const res = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })
  return ((await res.json()) as { result: unknown }).result
}

async function api<T>(method: string, path: string, body?: unknown): Promise<{ status: number; json: T }> {
  const res = await fetch(RELAYER_URL + path, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
  return { status: res.status, json: (await res.json()) as T }
}

async function main(): Promise<void> {
  // ---- 1. chain + deployment
  children.push(spawn('anvil', ['--chain-id', String(CHAIN_ID), '--port', '8545', '--silent'], { stdio: 'ignore' }))
  await waitFor(async () => (await pub.getChainId()) === CHAIN_ID, 'anvil')
  const deploy = spawnSync('forge', ['script', 'contracts/script/DeployQMSGasStation.s.sol:DeployQMSGasStation', '--rpc-url', RPC, '--broadcast'], {
    env: { ...process.env, PRIVATE_KEY: ANVIL_KEYS[0] }, encoding: 'utf8',
  })
  if (deploy.status !== 0) throw new Error(`forge script failed:\n${deploy.stdout}\n${deploy.stderr}`)
  const addr: Record<string, Address> = {}
  for (const m of deploy.stdout.matchAll(/(SponsorRegistry|SponsorVault|QuotaGuard|SessionManager|QMSForwarder|GaslessCounter)\s+(0x[0-9a-fA-F]{40})/g)) addr[m[1]] = m[2] as Address
  check('contracts deployed (6 addresses)', Object.keys(addr).length === 6, Object.keys(addr).join(','))

  // ---- 2. relayer
  const relayerKey = generatePrivateKey()
  const relayerAccount = privateKeyToAccount(relayerKey)
  await rpc('anvil_setBalance', [relayerAccount.address, '0x56BC75E2D63100000'])
  const relayer = spawn('bun', ['run', 'apps/relayer/src/index.ts'], {
    env: {
      ...process.env, PORT: '8799', QMS_RPC_URL: RPC, QMS_CHAIN_ID: String(CHAIN_ID), RELAYER_PRIVATE_KEY: relayerKey,
      SPONSOR_REGISTRY_ADDRESS: addr.SponsorRegistry, SPONSOR_VAULT_ADDRESS: addr.SponsorVault, QMS_FORWARDER_ADDRESS: addr.QMSForwarder,
      QUOTA_GUARD_ADDRESS: addr.QuotaGuard, SESSION_MANAGER_ADDRESS: addr.SessionManager,
      DATABASE_URL: join(tmpdir(), `qms-relayer-${Date.now()}.db`), FINALITY_CONFIRMATIONS: '3', MONITOR_INTERVAL_MS: '400',
    },
    stdio: 'inherit',
  })
  children.push(relayer)
  await waitFor(async () => (await api<{ status: string }>('GET', '/api/health')).status === 200, 'relayer')
  const health = (await api<{ status: string; relayer: { address: Address } }>('GET', '/api/health')).json
  check('relayer healthy', health.status === 'ok', health.relayer.address)

  // ---- 3. sponsor: register, authorize, deposit, activate (all via real signed transactions)
  const sponsor = privateKeyToAccount(ANVIL_KEYS[1])
  const sponsorWallet = createWalletClient({ account: sponsor, chain, transport: http(RPC) })
  const send = async (tx: { to: Address; data: Hex; value: string }) => {
    const hash = await sponsorWallet.sendTransaction({ to: tx.to, data: tx.data, value: BigInt(tx.value) })
    const r = await pub.waitForTransactionReceipt({ hash })
    if (r.status !== 'success') throw new Error(`sponsor tx reverted ${hash}`)
  }
  const policy = {
    dailyTxQuota: '3', perUserDailyTxQuota: '3', dailyGasQuota: '3000000', dailyReimbursementCap: '1000000000000000000',
    maxGasPerTx: '300000', maxFeePerGas: '100000000000', expiry: '0',
  }
  const reg = await api<{ transaction: { to: Address; data: Hex; value: string }; simulated: boolean }>('POST', '/api/apps', { name: 'Counter Demo', sponsor: sponsor.address, policy })
  check('register application prepared and dry-run', reg.status === 200 && reg.json.simulated)
  await send(reg.json.transaction)
  const appId = await pub.readContract({ address: addr.SponsorRegistry, abi: sponsorRegistryAbi, functionName: 'appCount' })
  const registryTx = (data: Hex) => send({ to: addr.SponsorRegistry, data, value: '0' })
  const incrementSel = toFunctionSelector('increment()')
  const counterAddr = addr.GaslessCounter
  await registryTx(encodeFunctionData({ abi: sponsorRegistryAbi, functionName: 'setRelayer', args: [appId, health.relayer.address, true] }))
  await registryTx(encodeFunctionData({ abi: sponsorRegistryAbi, functionName: 'setTarget', args: [appId, counterAddr, true] }))
  await registryTx(encodeFunctionData({ abi: sponsorRegistryAbi, functionName: 'setSelectors', args: [appId, counterAddr, [incrementSel], true] }))
  const dep = await api<{ transaction: { to: Address; data: Hex; value: string } }>('POST', `/api/apps/${appId}/deposit`, { amountQms: '5', from: sponsor.address })
  await send(dep.json.transaction)
  const act = await api<{ transaction: { to: Address; data: Hex; value: string } }>('POST', `/api/apps/${appId}/activate`, { active: true, from: sponsor.address })
  await send(act.json.transaction)
  const app = (await api<{ active: boolean; vault: { balanceWei: string }; relayer: { authorized: boolean } }>('GET', `/api/apps/${appId}`)).json
  check('sponsor registered, funded 5 QMS, activated', app.active && app.vault.balanceWei === '5000000000000000000' && app.relayer.authorized)

  // ---- 4. user with zero QMS authorizes a session, then runs gasless
  const userKey = generatePrivateKey()
  const user = privateKeyToAccount(userKey)
  const userWallet = createWalletClient({ account: user, chain, transport: http(RPC) })
  const store = createMemorySessionStore()
  const gs = createQMSGasStation({ chainId: CHAIN_ID, appId, relayerUrl: RELAYER_URL, rpcUrl: RPC, sessionStore: store, abis: { [addr.GaslessCounter.toLowerCase()]: gaslessCounterAbi } })
  check('user holds zero QMS', (await pub.getBalance({ address: user.address })) === 0n)
  const session = await gs.activateSession({
    wallet: userWallet, permissions: [{ contract: addr.GaslessCounter, functions: ['increment'] }], expiresIn: 3600, maxCalls: 20,
  })
  const status = await gs.getSessionStatus()
  check('session authorized (one signature)', status.active && session.sessionKey !== user.address)

  const q0 = await gs.getQuota(user.address)
  const results: RelayRecord[] = []
  for (let i = 0; i < 3; i++) results.push((await gs.execute({ contract: addr.GaslessCounter, functionName: 'increment' })).relay)
  check('3 sponsored requests included', results.every((r) => r.status === 'INCLUDED' || r.status === 'FINALIZED'))
  const q1 = await gs.getQuota(user.address)
  check('application quota decreased', BigInt(q1.remaining.appTx) === BigInt(q0.remaining.appTx) - 3n, `${q0.remaining.appTx} -> ${q1.remaining.appTx}`)
  check('user quota decreased', BigInt(q1.remaining.userTx) === BigInt(q0.remaining.userTx) - 3n, `${q0.remaining.userTx} -> ${q1.remaining.userTx}`)
  check('user still holds zero QMS', (await pub.getBalance({ address: user.address })) === 0n)

  const logs = await pub.getLogs({ address: addr.GaslessCounter, event: parseAbiItem('event ValueChanged(address indexed sender, uint256 previousValue, uint256 newValue)'), fromBlock: 0n })
  check('recipient saw the original user (ERC-2771)', logs.length === 3 && logs.every((l) => l.args.sender?.toLowerCase() === user.address.toLowerCase()))
  const tx = await pub.getTransaction({ hash: results[0].txHash as Hex })
  check('relayer paid the network fee', tx.from.toLowerCase() === health.relayer.address.toLowerCase())

  // ---- 5. rejections
  const rejectedRecipient = await gs.execute({ contract: zeroAddress.replace(/0$/, '1') as Address, functionName: 'increment', abi: gaslessCounterAbi }).catch((e: unknown) => e)
  check('unauthorized recipient rejected', rejectedRecipient instanceof QMSGasStationError && rejectedRecipient.code === 'CALL_NOT_ALLOWED', String((rejectedRecipient as Error).message))

  const apiExhausted = await gs.execute({ contract: addr.GaslessCounter, functionName: 'increment' }).catch((e: unknown) => e)
  check('exhausted quota rejected by the relayer', apiExhausted instanceof QMSGasStationError && apiExhausted.code === 'QUOTA_EXCEEDED' && apiExhausted.relay?.status === 'REJECTED')

  // Bypass the backend entirely: a fully authorized relayer submitting directly must still be refused by the contract.
  const local = await store.get(user.address, appId.toString())
  const directRequest = async (signerKey: Hex): Promise<{ req: ForwardRequest; signature: Hex }> => {
    const nonce = await pub.readContract({ address: addr.QMSForwarder, abi: qmsForwarderAbi, functionName: 'nonces', args: [user.address] })
    const req: ForwardRequest = {
      appId, from: user.address, to: addr.GaslessCounter, value: 0n, gas: 100_000n, maxFeePerGas: 5_000_000_000n, nonce,
      deadline: BigInt(Math.floor(Date.now() / 1000) + 600), data: incrementSel,
    }
    const signature = await privateKeyToAccount(signerKey).signTypedData({
      domain: forwarderDomain(CHAIN_ID, addr.QMSForwarder), types: forwardRequestTypes, primaryType: 'ForwardRequest', message: toForwarderStruct(req),
    })
    return { req, signature }
  }
  const errAbi = [...qmsForwarderAbi, ...quotaGuardAbi, ...sessionManagerAbi] as Abi
  const simulateDirect = async (req: ForwardRequest, signature: Hex): Promise<string> => {
    try {
      await pub.simulateContract({ address: addr.QMSForwarder, abi: errAbi, functionName: 'execute', args: [toForwarderStruct(req), signature], account: relayerAccount, gasPrice: 2_000_000_000n })
      return 'NO_REVERT'
    } catch (e) { return e instanceof Error ? e.message : String(e) }
  }
  const direct1 = await directRequest(local!.privateKey)
  const msg1 = await simulateDirect(direct1.req, direct1.signature)
  check('exhausted quota rejected by the SMART CONTRACT (backend bypassed)', /TxQuotaExceeded/.test(msg1), msg1.split('\n')[0])

  // ---- 6. raise the quota, run again, revoke, confirm the revoked session is dead
  const policyUp = { ...policy, dailyTxQuota: '20', perUserDailyTxQuota: '20' }
  const upd = await api<{ transaction: { to: Address; data: Hex; value: string } }>('PUT', `/api/apps/${appId}/policy`, { from: sponsor.address, policy: policyUp })
  await send(upd.json.transaction)
  const again = await gs.execute({ contract: addr.GaslessCounter, functionName: 'increment' })
  check('execution resumes after sponsor raises quota', again.relay.status === 'INCLUDED' || again.relay.status === 'FINALIZED')

  await gs.revokeSession({ wallet: userWallet })
  check('session revoked onchain', !(await pub.readContract({ address: addr.SessionManager, abi: sessionManagerAbi, functionName: 'isSessionValid', args: [user.address, local!.sessionKey] })))
  const revoked = await gs.execute({ contract: addr.GaslessCounter, functionName: 'increment', user: user.address }).catch((e: unknown) => e)
  check('revoked session cannot execute (SDK has no key)', revoked instanceof QMSGasStationError && revoked.code === 'SESSION_MISSING')
  const direct2 = await directRequest(local!.privateKey)
  const msg2 = await simulateDirect(direct2.req, direct2.signature)
  check('revoked session key rejected by the SMART CONTRACT', /InvalidSession/.test(msg2), msg2.split('\n')[0])
  const viaRelayer = await api<{ error: { code: string } }>('POST', '/api/relay', {
    request: { appId: appId.toString(), from: user.address, to: addr.GaslessCounter, value: '0', gas: '100000', maxFeePerGas: '5000000000', nonce: direct2.req.nonce.toString(), deadline: direct2.req.deadline.toString(), data: incrementSel },
    signature: direct2.signature,
  })
  check('revoked session rejected by the relayer API', viaRelayer.status === 422 && viaRelayer.json.error.code === 'INVALID_SIGNATURE', viaRelayer.json.error.code)

  // ---- 7. accounting + finality
  await rpc('anvil_mine', ['0xa'])
  await sleep(1500)
  const list = (await api<{ relays: RelayRecord[] }>('GET', `/api/relay?appId=${appId}&limit=50`)).json.relays
  const included = list.filter((r) => r.txHash && (r.status === 'FINALIZED' || r.status === 'INCLUDED'))
  check('included transactions reached FINALIZED', included.length === 4 && included.every((r) => r.status === 'FINALIZED'), included.map((r) => r.status).join(','))
  const reimbursed = included.reduce((s, r) => s + BigInt(r.reimbursedWei ?? '0'), 0n)
  const credits = await pub.readContract({ address: addr.SponsorVault, abi: sponsorVaultAbi, functionName: 'creditsOf', args: [relayerAccount.address] })
  check('relayer credits equal recorded reimbursements', credits === reimbursed && credits > 0n, `${credits} wei`)
  const reserved = await pub.readContract({ address: addr.SponsorVault, abi: sponsorVaultAbi, functionName: 'reservedOf', args: [appId] })
  const bal = await pub.readContract({ address: addr.SponsorVault, abi: sponsorVaultAbi, functionName: 'balanceOf', args: [appId] })
  check('no dangling reservation; sponsor balance reduced by reimbursements', reserved === 0n && bal === 5n * 10n ** 18n - credits)
  for (const r of included) console.log(`      ${r.txHash}  paid ${r.relayerCostWei}  reimbursed ${r.reimbursedWei}  delta ${r.reconciliationDeltaWei}`)
}

main()
  .catch((e: unknown) => {
    failures += 1
    console.error(e instanceof Error ? e.message : e)
  })
  .finally(() => {
    for (const c of children) c.kill('SIGTERM')
    console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`)
    process.exit(failures === 0 ? 0 : 1)
  })
