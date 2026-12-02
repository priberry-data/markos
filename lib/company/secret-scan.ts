// Key-shaped text, kept off founder-facing lists that show what agents wrote (What happened).
// A model can echo a key it read; code hides the key-shaped part. The morning brief email also
// matches this install's own secret values exactly (liveSecrets, holdsSecret), outside keys
// (./outside-keys.ts, Slice 6b-0) included.
import { storedOutsideSecrets } from './outside-keys'

const PATTERNS: RegExp[] = [
  /sk-ant-[A-Za-z0-9_-]{8,}/g,              // Anthropic
  /\bsk-[A-Za-z0-9_-]{20,}/g,                // OpenAI-style
  /\bAIza[0-9A-Za-z_-]{30,}/g,               // Google
  /\bghp_[A-Za-z0-9]{30,}/g,                 // GitHub
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,         // Slack
  /\bAKIA[0-9A-Z]{16}\b/g,                   // AWS
  /\bre_[A-Za-z0-9_]{20,}/g,                 // Resend
  /\br8_[A-Za-z0-9]{20,}/g,                  // Replicate
  /\bfc-[A-Za-z0-9]{20,}/g,                  // Firecrawl
  /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{10,}/g, // Stripe secret, restricted and publishable keys (6b-0)
  /\bwhsec_[A-Za-z0-9]{10,}/g,               // Stripe webhook signing secret
  /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:[^\s@]+@\S*/gi, // a URL with a password in it (database URLs)
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, // JWT
  /\b[0-9a-f]{40,}\b/gi,                     // long hex
]

export const HIDDEN_KEY = '[hidden: looked like a key]'

/** Whether the text holds something key-shaped. */
export function looksSecret(text: string): boolean {
  return PATTERNS.some(re => { re.lastIndex = 0; return re.test(text) })
}

/** The text with every key-shaped part replaced (by HIDDEN_KEY, or what the caller says). */
export function hideSecrets(text: string, replacement = HIDDEN_KEY): string {
  return PATTERNS.reduce((t, re) => t.replace(re, replacement), text)
}

/** Below this length a value is too common to match on (an empty one would match every line). */
const MIN_SECRET_LENGTH = 8

/** Env names whose values are secrets: keys, tokens, secrets, passwords, connection URLs. */
const SECRET_NAME = /(?:_KEY|_TOKEN|_SECRET|_PASSWORD|_PASS|_PWD|_DSN)$|^DATA_URL_|^DATABASE_URL$|_DB_URL$/

/**
 * This install's own secret values, read when called: every env value whose name marks it as a
 * secret (…_KEY, …_TOKEN, …_SECRET, …_PASSWORD, the product database URLs DATA_URL_…), the
 * local token, and every key in outside-keys.json (6b-0). Empty and very short values are left out.
 */
export function liveSecrets(env: Record<string, string | undefined> = process.env, localToken: string | null = null, stored: string[] = storedOutsideSecrets()): string[] {
  const named = Object.entries(env).filter(([k]) => SECRET_NAME.test(k)).map(([, v]) => v)
  return [...new Set([...named, localToken, ...stored]
    .map(v => (v ?? '').trim())
    .filter(v => v.length >= MIN_SECRET_LENGTH))]
}

/** Whether the text holds something key-shaped, or one of `secrets` exactly. */
export function holdsSecret(text: string, secrets: string[] = []): boolean {
  return looksSecret(text) || secrets.some(s => s.length >= MIN_SECRET_LENGTH && text.includes(s))
}
