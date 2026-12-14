// The one way MarkOS's connectors reach an outside service (Slice 6b-0, D70). Read-only by
// construction:
//   - GET only: any other method throws before a request is made;
//   - only the service's own API host (api.github.com, api.stripe.com, plausible.io), over https,
//     and no redirects followed, so a key can never be carried to another address. The host is
//     built per request from code (7c-3, D108): Plausible's may be a self-hosted one you typed,
//     checked again here by the same rule as Connect (a public name only, no port, path, login, IP
//     address or local name); GitHub and Stripe never take a typed host;
//   - a 20-second limit, and at most 5 MB read from an answer (streamed and cut, review 6b);
//   - never while NODE_TLS_REJECT_UNAUTHORIZED=0 turns off certificate checks for this process
//     (review 6b): a key is never sent where the address can't be proven;
//   - every error is built by code from the service's name and the HTTP status, never from the
//     request, its headers (which carry the key) or the response body.
// The key goes in a header set here; it is never logged, and nothing here prints.

import { PLAUSIBLE_HOST, plausibleHost } from './key-shapes'

export type ConnectorService = 'github' | 'stripe' | 'plausible'

const HOSTS: Record<ConnectorService, string> = { github: 'api.github.com', stripe: 'api.stripe.com', plausible: PLAUSIBLE_HOST }
const NAMES: Record<ConnectorService, string> = { github: 'GitHub', stripe: 'Stripe', plausible: 'Plausible' }
/** The services that may be read at a host you typed (a self-hosted Plausible). */
const TYPED_HOST: ReadonlySet<ConnectorService> = new Set(['plausible'])

/** The one host this request may go to, built by code; null when the typed host is refused. */
function hostFor(req: OutsideRequest): string | null {
  if (req.host === undefined) return HOSTS[req.service]
  if (!TYPED_HOST.has(req.service)) return null
  const h = plausibleHost(req.host)
  return 'host' in h && h.host === req.host.trim().toLowerCase() ? h.host : null
}
export const OUTSIDE_TIMEOUT_MS = 20_000
/** The most MarkOS reads from one answer (a page of 100 Stripe subscriptions is well under 1 MB). */
export const OUTSIDE_MAX_BYTES = 5 * 1024 * 1024

/** A refused or failed outside read. Its message is code's own words; `status` is the HTTP status (0: no answer). */
export class OutsideError extends Error {
  override name = 'OutsideError'
  constructor(readonly service: ConnectorService, readonly status: number, message: string) { super(message) }
}

/** Not an HTTP status: a 403 or 429 that says the rate limit is used up (GitHub answers 403 for it). */
export const RATE_LIMITED = -429

/** A refusal for the rate limit, told apart from "the key can't read this" by the service's own headers. */
export function isRateLimited(status: number, headers: Headers): boolean {
  if (status !== 403 && status !== 429) return false
  return headers.get('x-ratelimit-remaining') === '0' || headers.has('retry-after')
}

/** Certificate checks are off for this whole process (Node's own switch). */
export const certificatesOff = (env: Record<string, string | undefined> = process.env) => env.NODE_TLS_REJECT_UNAUTHORIZED === '0'

/** The plain words for a status, by code. */
export function outsideErrorText(service: ConnectorService, status: number): string {
  const name = NAMES[service]
  if (status === RATE_LIMITED) return `${name}’s rate limit for this key is used up. MarkOS tries again next time.`
  if (status === 401) return `${name} refused the key: it may be wrong, expired or removed.`
  if (status === 403) return `${name} said the key can’t read this. Check its read permissions.`
  if (status === 404) return `${name} couldn’t find it. Check the name, or that the key can see it.`
  if (status === 429) return `${name} asked MarkOS to slow down. It tries again next time.`
  if (status >= 500) return `${name} had a problem on its side (${status}). It tries again next time.`
  if (status === 0) return `MarkOS couldn’t reach ${name}.`
  return `${name} answered ${status}.`
}

export interface OutsideRequest {
  service: ConnectorService
  /** The path and query on the service's API host, built by code ("/repos/o/r/issues?state=open"). */
  path: string
  method?: string
  /** Header name to value, the key's own header included; never logged. */
  headers?: Record<string, string>
  /** A self-hosted Plausible's host name, as Connect saved it (7c-3). Refused for any other service. */
  host?: string
}

/**
 * One read from an outside service. Returns the parsed JSON body and the response headers (for
 * pagination). Throws OutsideError with code's words on anything else.
 */
export async function outsideGet<T = unknown>(req: OutsideRequest): Promise<{ body: T; headers: Headers }> {
  const method = (req.method ?? 'GET').toUpperCase()
  if (method !== 'GET') throw new OutsideError(req.service, 0, `MarkOS only reads from ${NAMES[req.service]}: a ${method} request was refused before it was sent.`)
  if (!req.path.startsWith('/') || req.path.startsWith('//') || /[\s\\]/.test(req.path)) throw new OutsideError(req.service, 0, `MarkOS refused an address it didn’t build for ${NAMES[req.service]}.`)
  if (certificatesOff()) throw new OutsideError(req.service, 0, `MarkOS won’t send a key to ${NAMES[req.service]} while NODE_TLS_REJECT_UNAUTHORIZED=0 turns off certificate checks. Remove that setting and start MarkOS again.`)
  const host = hostFor(req)
  if (!host) throw new OutsideError(req.service, 0, `MarkOS refused an address it didn’t build for ${NAMES[req.service]}.`)
  const url = new URL(`https://${host}${req.path}`)
  // The address can only be that one host, whatever the path held.
  if (url.host !== host || url.protocol !== 'https:') throw new OutsideError(req.service, 0, `MarkOS refused an address it didn’t build for ${NAMES[req.service]}.`)
  let res: Response
  try {
    res = await fetch(url, { method: 'GET', headers: req.headers ?? {}, redirect: 'error', signal: AbortSignal.timeout(OUTSIDE_TIMEOUT_MS) })
  } catch {
    // A timeout, a refused redirect, no network or a certificate problem: never the error's own text.
    throw new OutsideError(req.service, 0, outsideErrorText(req.service, 0))
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined)
    const status = isRateLimited(res.status, res.headers) ? RATE_LIMITED : res.status
    throw new OutsideError(req.service, status, outsideErrorText(req.service, status))
  }
  const tooBig = () => new OutsideError(req.service, res.status, `${NAMES[req.service]} sent a larger answer than MarkOS reads.`)
  if (Number(res.headers.get('content-length') ?? 0) > OUTSIDE_MAX_BYTES) {
    await res.body?.cancel().catch(() => undefined)
    throw tooBig()
  }
  // Streamed and counted, so an answer with no length (or a wrong one) can't fill memory.
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    const reader = res.body?.getReader()
    while (reader) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > OUTSIDE_MAX_BYTES) {
        await reader.cancel().catch(() => undefined)
        throw tooBig()
      }
      chunks.push(value)
    }
  } catch (err) {
    if (err instanceof OutsideError) throw err
    throw new OutsideError(req.service, 0, outsideErrorText(req.service, 0))
  }
  try {
    return { body: JSON.parse(Buffer.concat(chunks).toString('utf8')) as T, headers: res.headers }
  } catch {
    throw new OutsideError(req.service, res.status, `${NAMES[req.service]} sent an answer MarkOS couldn’t read.`)
  }
}
