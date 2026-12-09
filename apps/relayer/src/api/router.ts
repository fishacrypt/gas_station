import { isAddress, parseEther, type Address } from 'viem'
import { sponsorVaultAbi } from '@qms/abi'
import type { HealthResponse } from '@qms/shared'
import type { RelayerConfig } from '../config'
import type { RelayDb } from '../db'
import type { Monitor } from '../monitor/monitor'
import { isRpcFailure, type Clients } from '../rpc'
import type { RelayerSigner } from '../signer/relayerSigner'
import {
  AppsService, parseAddress, parseAppId, parsePolicy,
} from '../services/apps'
import type { RelayService } from '../services/relay'
import type { SessionService } from '../services/sessions'
import { classifyStatus, parseRelayBody, parseSessionBody, parseRevokeBody } from './validation'
import { ApiError, RateLimiter, corsHeaders, errorResponse, jsonResponse, readJson } from './http'

export interface Deps {
  cfg: RelayerConfig
  clients: Clients
  signer: RelayerSigner
  db: RelayDb
  relay: RelayService
  sessions: SessionService
  apps: AppsService
  monitor: Monitor
}

export function createHandler(d: Deps) {
  const readLimiter = new RateLimiter(d.cfg.rateLimitPerMinute * 4)
  const writeLimiter = new RateLimiter(d.cfg.rateLimitPerMinute)

  async function route(req: Request, url: URL): Promise<Response> {
    const path = url.pathname.replace(/\/+$/, '') || '/'
    const method = req.method
    let m: RegExpMatchArray | null

    if (method === 'GET' && path === '/api/health') return jsonResponse(await health(d))

    if (method === 'POST' && path === '/api/relay') {
      const body = parseRelayBody(await readJson(req, d.cfg.maxBodyBytes))
      const headerKey = req.headers.get('idempotency-key') ?? undefined
      const record = await d.relay.submit({
        request: body.request,
        signature: body.signature,
        idempotencyKey: headerKey ?? body.idempotencyKey,
      })
      if (record.status === 'REJECTED') {
        const code = record.rejectionCode ?? 'INTERNAL'
        const status = code === 'RPC_UNAVAILABLE' ? 503 : code === 'RATE_LIMITED' ? 429 : 422
        return jsonResponse({ error: { code, message: record.rejectionMessage }, relay: record }, status)
      }
      return jsonResponse({ relay: record }, 202)
    }
    if (method === 'GET' && path === '/api/relay') {
      const appId = url.searchParams.get('appId') ?? undefined
      const user = url.searchParams.get('user') ?? undefined
      if (user && !isAddress(user)) throw new ApiError(400, 'BAD_REQUEST', 'user must be an address')
      const limit = Math.min(Math.max(Number(url.searchParams.get('limit') ?? '50') || 50, 1), 200)
      return jsonResponse({ relays: d.db.list({ appId, user, limit }) })
    }
    if (method === 'GET' && (m = path.match(/^\/api\/relay\/([0-9a-f-]{36})$/))) {
      const record = d.db.get(m[1])
      if (!record) throw new ApiError(404, 'NOT_FOUND', 'Relay not found')
      return jsonResponse({ relay: record, statusClass: classifyStatus(record.status) })
    }
    if (method === 'GET' && path === '/api/stats') {
      return jsonResponse(d.db.stats(url.searchParams.get('appId') ?? undefined))
    }

    if (method === 'POST' && path === '/api/sessions') {
      const b = parseSessionBody(await readJson(req, d.cfg.maxBodyBytes))
      const result = await d.sessions.register(b.authorization, b.targets, b.selectors, b.signature)
      return jsonResponse(result, result.status === 'REVERTED' ? 422 : 202)
    }
    if (method === 'DELETE' && (m = path.match(/^\/api\/sessions\/(0x[0-9a-fA-F]{40}):(0x[0-9a-fA-F]{40})$/))) {
      const b = parseRevokeBody(await readJson(req, d.cfg.maxBodyBytes))
      const result = await d.sessions.revoke(m[1] as Address, m[2] as Address, b.deadline, b.signature)
      return jsonResponse(result, result.status === 'REVERTED' ? 422 : 202)
    }

    if (method === 'POST' && path === '/api/apps') {
      const b = (await readJson(req, d.cfg.maxBodyBytes)) as Record<string, unknown>
      const sponsor = parseAddress(b.sponsor, 'sponsor')
      const name = typeof b.name === 'string' ? b.name : ''
      const data = d.apps.registerApp(name, sponsor, parsePolicy(b.policy))
      return jsonResponse(await d.apps.prepare(d.cfg.addresses.registry, data, 0n, sponsor))
    }
    if ((m = path.match(/^\/api\/apps\/(\d+)(?:\/(deposit|activate|policy|usage|quota))?$/))) {
      const appId = parseAppId(m[1])
      const action = m[2]
      if (method === 'GET' && !action) return jsonResponse(await d.apps.getApp(appId))
      if (method === 'GET' && action === 'quota') {
        const user = url.searchParams.get('user')
        if (user && !isAddress(user)) throw new ApiError(400, 'BAD_REQUEST', 'user must be an address')
        return jsonResponse(await d.apps.getQuota(appId, (user as Address | null) ?? null))
      }
      if (method === 'GET' && action === 'usage') {
        const app = await d.apps.getApp(appId)
        return jsonResponse({ appId: appId.toString(), relays: d.db.stats(appId.toString()), today: app.today, vault: app.vault })
      }
      if (method === 'POST' && action === 'deposit') {
        const b = (await readJson(req, d.cfg.maxBodyBytes)) as Record<string, unknown>
        const wei = typeof b.amountWei === 'string' ? BigInt(b.amountWei) : typeof b.amountQms === 'string' ? parseEther(b.amountQms) : 0n
        if (wei <= 0n) throw new ApiError(400, 'BAD_REQUEST', 'amountWei or amountQms must be positive')
        const from = typeof b.from === 'string' ? parseAddress(b.from, 'from') : undefined
        return jsonResponse(await d.apps.prepare(d.cfg.addresses.vault, d.apps.deposit(appId), wei, from))
      }
      if (method === 'POST' && action === 'activate') {
        const b = (await readJson(req, d.cfg.maxBodyBytes)) as Record<string, unknown>
        const from = typeof b.from === 'string' ? parseAddress(b.from, 'from') : undefined
        const active = b.active !== false
        return jsonResponse(await d.apps.prepare(d.cfg.addresses.registry, d.apps.setActive(appId, active), 0n, from))
      }
      if (method === 'PUT' && action === 'policy') {
        const b = (await readJson(req, d.cfg.maxBodyBytes)) as Record<string, unknown>
        const from = typeof b.from === 'string' ? parseAddress(b.from, 'from') : undefined
        return jsonResponse(await d.apps.prepare(d.cfg.addresses.registry, d.apps.setPolicy(appId, parsePolicy(b.policy)), 0n, from))
      }
    }
    throw new ApiError(404, 'NOT_FOUND', `No route for ${method} ${path}`)
  }

  return async function handle(req: Request, ip: string): Promise<Response> {
    const url = new URL(req.url)
    const cors = corsHeaders(req.headers.get('origin'), d.cfg.corsOrigins)
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors })
    try {
      const write = req.method !== 'GET'
      const wait = (write ? writeLimiter : readLimiter).check(`${write ? 'w' : 'r'}:${ip}`)
      if (wait > 0) {
        const r = errorResponse(new ApiError(429, 'RATE_LIMITED'), cors)
        r.headers.set('retry-after', String(wait))
        return r
      }
      const res = await route(req, url)
      for (const [k, v] of Object.entries(cors)) res.headers.set(k, v)
      return res
    } catch (err) {
      if (err instanceof ApiError) return errorResponse(err, cors)
      if (isRpcFailure(err)) return errorResponse(new ApiError(503, 'RPC_UNAVAILABLE'), cors)
      console.error('[api] unhandled error', err)
      return errorResponse(new ApiError(500, 'INTERNAL'), cors)
    }
  }
}

async function health(d: Deps): Promise<HealthResponse> {
  const started = Date.now()
  let blockNumber: string | null = null
  let latency: number | null = null
  let connected = false
  let creditsWei = '0'
  let balance = d.monitor.state.relayerBalanceWei ?? 0n
  try {
    const [block, bal, credits] = await Promise.all([
      d.clients.publicClient.getBlockNumber(),
      d.clients.publicClient.getBalance({ address: d.signer.address }),
      d.clients.publicClient.readContract({ address: d.cfg.addresses.vault, abi: sponsorVaultAbi, functionName: 'creditsOf', args: [d.signer.address] }),
    ])
    blockNumber = block.toString()
    latency = Date.now() - started
    connected = true
    balance = bal
    creditsWei = credits.toString()
  } catch {
    connected = false
  }
  const low = balance < d.cfg.minRelayerBalanceWei
  const dbOk = d.db.ping()
  return {
    status: connected && dbOk && !low ? 'ok' : 'degraded',
    chainId: d.cfg.chainId,
    rpc: { connected, blockNumber, latencyMs: latency },
    relayer: {
      address: d.signer.address,
      balanceWei: balance.toString(),
      creditsWei,
      lowBalance: low,
      pendingNonce: d.signer.cachedNonce,
    },
    database: { ok: dbOk },
    contracts: {
      SponsorRegistry: d.cfg.addresses.registry,
      SponsorVault: d.cfg.addresses.vault,
      QMSForwarder: d.cfg.addresses.forwarder,
      QuotaGuard: d.cfg.addresses.quotaGuard,
      SessionManager: d.cfg.addresses.sessionManager,
    },
    time: Date.now(),
  }
}

