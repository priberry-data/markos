'use client'
// Every change the MarkOS window makes carries this boot's nonce (see proxy.ts and
// lib/utils/local-guard.ts). This wraps fetch once, as soon as the page's code loads, so no
// card or button has to remember. After a server restart the old nonce is refused as stale:
// the wrapper fetches a fresh cookie and sends the change once more.
const NONCE_COOKIE = 'markos_nonce'
const NONCE_HEADER = 'x-markos-nonce'
const SAFE = new Set(['GET', 'HEAD', 'OPTIONS'])

function readNonce(): string | null {
  const m = document.cookie.match(new RegExp(`(?:^|; )${NONCE_COOKIE}=([^;]*)`))
  return m ? decodeURIComponent(m[1]) : null
}

function install() {
  const w = window as Window & { __markosFetch?: boolean }
  if (w.__markosFetch) return
  w.__markosFetch = true
  const original = window.fetch.bind(window)
  const send = (input: RequestInfo | URL, init: RequestInit | undefined) => {
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined))
    const n = readNonce()
    if (n) headers.set(NONCE_HEADER, n)
    return original(input instanceof Request ? input.clone() : input, { ...init, headers })
  }
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase()
    const url = new URL(input instanceof Request ? input.url : String(input), location.href)
    if (SAFE.has(method) || url.origin !== location.origin) return original(input, init)
    const res = await send(input, init)
    if (res.status !== 403) return res
    const code = await res.clone().json().then((b: { code?: string }) => b?.code, () => undefined)
    if (code !== 'stale') return res
    await original(location.pathname, { method: 'HEAD', cache: 'no-store' }).catch(() => null)
    return send(input, init)
  }
}

if (typeof window !== 'undefined') install()

export function NonceFetch() {
  return null
}
