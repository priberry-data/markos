// Next.js proxy (formerly middleware): every request except static files passes the local guard.
// Pages too, not just /api: a DNS-rebound page could otherwise read the founder's data from a page GET.
import { randomBytes } from 'node:crypto'
import { NextResponse, type NextRequest } from 'next/server'
import { checkLocalRequest, NONCE_COOKIE, NONCE_HEADER, readLocalToken, TOKEN_HEADER } from '@/lib/utils/local-guard'

// One nonce per server start, kept in memory only (never on disk). globalThis keeps it across
// dev-mode reloads of this module. The window gets it as a session cookie on every read and
// sends it back on every change (components/nonce-fetch.tsx).
const g = globalThis as { __markosNonce?: string }
const nonce = (g.__markosNonce ??= randomBytes(32).toString('hex'))

export function proxy(req: NextRequest) {
  const verdict = checkLocalRequest(
    {
      method: req.method,
      host: req.headers.get('host'),
      origin: req.headers.get('origin'),
      secFetchSite: req.headers.get('sec-fetch-site'),
      token: req.headers.get(TOKEN_HEADER),
      nonce: req.headers.get(NONCE_HEADER),
      path: req.nextUrl.pathname,
    },
    readLocalToken(),
    nonce,
  )
  if (!verdict.ok) return NextResponse.json({ error: verdict.reason, code: verdict.code }, { status: 403 })
  const res = NextResponse.next()
  if (req.cookies.get(NONCE_COOKIE)?.value !== nonce) {
    res.cookies.set(NONCE_COOKIE, nonce, { path: '/', sameSite: 'strict', httpOnly: false, secure: false })
  }
  return res
}

export const config = { matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'] }
