// The shape checks for outside keys (Slice 6b-3, D80, D81), in one module with no imports, so the
// key file (./outside-keys.ts) and Connect (./connections.ts) use the same rules without importing
// each other (review 6b: a key from MARKOS_GITHUB_TOKEN or MARKOS_STRIPE_KEY passes the same checks
// as one typed into Connect).

export const CLASSIC_TOKEN_REFUSED = 'Classic tokens can change your code. Make a fine-grained token with read access.'
export const GITHUB_TOKEN_SHAPE = 'That doesn’t look like a GitHub fine-grained token (it starts with github_pat_).'
export const SECRET_KEY_REFUSED = 'Secret keys can move money. Make a restricted key with read access.'
export const STRIPE_KEY_SHAPE = 'That doesn’t look like a Stripe restricted key (it starts with rk_live_ or rk_test_).'

/** Why a GitHub token is refused, or null when it is a fine-grained token (or empty: a public repo needs none). */
export function githubTokenProblem(token: string): string | null {
  const t = token.trim()
  if (!t) return null
  if (/^gh[pousr]_/.test(t)) return CLASSIC_TOKEN_REFUSED
  if (!/^github_pat_[A-Za-z0-9_]{20,255}$/.test(t)) return GITHUB_TOKEN_SHAPE
  return null
}

export const CLASSIC_WRITE_TOKEN_REFUSED = 'Classic tokens reach every repo you can. Make a fine-grained token for this one repo.'

/** Why the AI Engineer's write token is refused (7a-4, D105), or null: fine-grained `github_pat_` only, never empty. */
export function githubWriteTokenProblem(token: string): string | null {
  const t = token.trim()
  if (/^gh[pousr]_/.test(t)) return CLASSIC_WRITE_TOKEN_REFUSED
  if (!/^github_pat_[A-Za-z0-9_]{20,255}$/.test(t)) return GITHUB_TOKEN_SHAPE
  return null
}

/** Why a Stripe key is refused, or null when it is a restricted key. */
export function stripeKeyProblem(key: string): string | null {
  const k = key.trim()
  if (/^sk_(live|test)_/.test(k)) return SECRET_KEY_REFUSED
  if (!/^rk_(live|test)_[A-Za-z0-9]{10,255}$/.test(k)) return STRIPE_KEY_SHAPE
  return null
}

export const isTestKey = (key: string) => /^rk_test_/.test(key.trim())

// ---- Plausible (7c-3, D108) ---------------------------------------------------------------

export const PLAUSIBLE_KEY_SHAPE = 'That doesn’t look like a Plausible Stats API key. Make one in Plausible: Account settings, API keys.'
/** Plausible's own address; a self-hosted one is typed at Connect. */
export const PLAUSIBLE_HOST = 'plausible.io'
export const PLAUSIBLE_HOST_REFUSED = 'Type the address of your own Plausible as a name only, like stats.example.com: https, no port, no path, and never this computer or a local address.'
export const PLAUSIBLE_SITE_SHAPE = 'Type the site as Plausible names it, like example.com.'

/** Why a Plausible Stats API key is refused, or null. Its keys are long letters, digits, - and _. */
export function plausibleKeyProblem(key: string): string | null {
  return /^[A-Za-z0-9_-]{32,128}$/.test(key.trim()) ? null : PLAUSIBLE_KEY_SHAPE
}

const LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?'
const NAME = new RegExp(`^(?=.{1,253}$)${LABEL}(?:\\.${LABEL})+$`)
const LOCAL_NAMES = /(^|\.)(localhost|local|internal|lan|home|arpa|test|invalid|example)$/

/**
 * A Plausible address to send the key to (7c-3, D108): a public DNS name only, so https and its
 * certificate check apply. Refused: a scheme other than https (a typed "https://" is dropped), a
 * port, a path, a login, an IP address, and this computer's or a local network's names. The same
 * check runs at Connect and on every read (outside-fetch.ts), so a hand-edited key file can't move it.
 */
export function plausibleHost(typed: string): { host: string } | { error: string } {
  let t = typed.trim().toLowerCase()
  if (!t) return { host: PLAUSIBLE_HOST }
  if (t.startsWith('https://')) t = t.slice('https://'.length)
  t = t.replace(/\/+$/, '')
  if (!NAME.test(t) || LOCAL_NAMES.test(t) || /^[0-9.]+$/.test(t) || /\.[0-9]+$/.test(t)) return { error: PLAUSIBLE_HOST_REFUSED }
  return { host: t }
}

/** A Plausible site id: a domain as Plausible names it (example.com, blog.example.com). */
export function plausibleSiteProblem(site: string): string | null {
  return NAME.test(site.trim().toLowerCase()) ? null : PLAUSIBLE_SITE_SHAPE
}
