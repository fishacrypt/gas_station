import { loadConfig } from './config'
import { RelayDb } from './db'
import { createClients, verifyChain } from './rpc'
import { RelayerSigner } from './signer/relayerSigner'
import { RelayService } from './services/relay'
import { AppsService } from './services/apps'
import { SessionService } from './services/sessions'
import { Monitor } from './monitor/monitor'
import { createHandler } from './api/router'

async function main(): Promise<void> {
  // 1. Validate configuration. Throws one readable error listing every problem; never prints secret values.
  const cfg = loadConfig()
  const clients = createClients(cfg)

  // 2. Network validation: refuse to run against the wrong chain.
  await verifyChain(clients, cfg.chainId)

  const db = new RelayDb(cfg.databasePath)
  const interrupted = db.failInterrupted()
  if (interrupted > 0) console.warn(`[relayer] marked ${interrupted} interrupted request(s) as REJECTED`)

  const signer = new RelayerSigner(clients)
  const relay = new RelayService(cfg, clients, signer, db)
  await relay.init()
  const monitor = new Monitor(cfg, clients, db)
  const handler = createHandler({
    cfg, clients, signer, db, relay,
    sessions: new SessionService(cfg, clients, signer),
    apps: new AppsService(cfg, clients),
    monitor,
  })

  const server = Bun.serve({
    port: cfg.port,
    maxRequestBodySize: cfg.maxBodyBytes,
    fetch(req, srv) {
      // Never trust client-supplied forwarding headers unless an explicitly trusted ingress is configured.
      const forwarded = cfg.trustProxyHeaders
        ? req.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
        : undefined
      const ip = forwarded || srv.requestIP(req)?.address || 'unknown'
      return handler(req, ip)
    },
  })
  monitor.start()

  console.log(`[relayer] QMS Gas Station relayer listening on :${server.port}`)
  console.log(`[relayer] chain ${cfg.chainId}, relayer address ${signer.address}`)

  const shutdown = () => {
    monitor.stop()
    void server.stop()
    process.exit(0)
  }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err)
  process.exit(1)
})
