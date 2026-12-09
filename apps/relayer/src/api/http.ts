import { ERROR_CODES, type ApiErrorBody, type ErrorCode } from '@qms/shared'

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    message?: string,
    readonly details?: string,
  ) {
    super(message ?? ERROR_CODES[code])
  }
}

export function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(
    JSON.stringify(body, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v)),
    { status, headers: { 'content-type': 'application/json', ...headers } },
  )
}

export function errorResponse(err: ApiError, headers: Record<string, string> = {}): Response {
  const body: ApiErrorBody = { error: { code: err.code, message: err.message, details: err.details } }
  return jsonResponse(body, err.status, headers)
}

export function corsHeaders(origin: string | null, allowed: string[]): Record<string, string> {
  const allowAny = allowed.includes('*')
  const ok = allowAny || (origin !== null && allowed.includes(origin))
  return {
    'access-control-allow-origin': ok ? (allowAny ? '*' : (origin as string)) : 'null',
    'access-control-allow-methods': 'GET,POST,PUT,DELETE,OPTIONS',
    'access-control-allow-headers': 'content-type,idempotency-key',
    'access-control-max-age': '600',
    vary: 'origin',
  }
}

/** Fixed-window per-key limiter. In-memory: use a shared store if the relayer is ever horizontally scaled. */
export class RateLimiter {
  private readonly hits = new Map<string, { count: number; resetAt: number }>()

  constructor(
    private readonly limit: number,
    private readonly windowMs = 60_000,
  ) {}

  /** Returns seconds to wait when limited, otherwise 0. */
  check(key: string, now = Date.now()): number {
    if (this.hits.size > 10_000) this.sweep(now)
    const entry = this.hits.get(key)
    if (!entry || entry.resetAt <= now) {
      this.hits.set(key, { count: 1, resetAt: now + this.windowMs })
      return 0
    }
    entry.count += 1
    return entry.count > this.limit ? Math.ceil((entry.resetAt - now) / 1000) : 0
  }

  private sweep(now: number): void {
    for (const [k, v] of this.hits) if (v.resetAt <= now) this.hits.delete(k)
  }
}

/** Reads a JSON body with a hard size cap. */
export async function readJson(req: Request, maxBytes: number): Promise<unknown> {
  const declared = Number(req.headers.get('content-length') ?? '0')
  if (declared > maxBytes) throw new ApiError(413, 'BAD_REQUEST', 'Request body too large.')
  const text = await req.text()
  if (text.length > maxBytes) throw new ApiError(413, 'BAD_REQUEST', 'Request body too large.')
  try {
    return JSON.parse(text) as unknown
  } catch {
    throw new ApiError(400, 'BAD_REQUEST', 'Body must be valid JSON.')
  }
}
