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
