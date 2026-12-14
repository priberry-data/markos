// Settings → Connections for outside services (Slice 6b-0): the Support inbox, GitHub and Stripe,
// and (7c-3, D108) Plausible: a site, a Stats API key and, for a self-hosted one, its address.
// Connect, Test and Disconnect are founder clicks (app/api/settings/connections/[service], behind
// the window's nonce like every change, proxy.ts). Keys go to ./outside-keys.ts only. No answer
// from here ever carries a key: the screens show "Connected" and the plain settings (the address,
// the repo), never the value.
// 7b-3 (D105): `github_write`, the AI Engineer's write access, one per product and repo, separate
// from the read-only GitHub row. No env override. Test reads with GETs only (lib/engineer/open-pr.ts).
import { db } from '@/lib/db'
import { nowIso } from '@/lib/utils/clock'
import { deleteOutsideKey, envKeyProblem, hasOutsideKey, readOutsideKey, writeOutsideKey, type ConnectService } from './outside-keys'
import { PLAUSIBLE_HOST, githubTokenProblem, githubWriteTokenProblem, isTestKey, plausibleHost, plausibleKeyProblem, plausibleSiteProblem, stripeKeyProblem } from './key-shapes'

export interface ConnectionView {
  service: ConnectService
  name: string
  connected: boolean
  /** Plain settings to show (the mailbox address, the repo, "test data"); never a key. */
  detail: string | null
  /** From an env override (MARKOS_…): Disconnect can't remove it. */
  fromEnv: boolean
  /** Why the env override's key is refused (the same checks as Connect), or null; a refused one is never used. */
  envProblem: string | null
}

export const SERVICE_NAMES: Record<ConnectService, string> = { imap: 'Support inbox', github: 'GitHub', stripe: 'Stripe', github_write: 'AI Engineer: write access', plausible: 'Plausible' }

/** The env overrides; github_write has none (D105). */
const ENV_NAMES: Partial<Record<ConnectService, string>> = { imap: 'MARKOS_IMAP_PASSWORD', github: 'MARKOS_GITHUB_TOKEN', stripe: 'MARKOS_STRIPE_KEY', plausible: 'MARKOS_PLAUSIBLE_KEY' }

/** What Settings shows for one product: one row per service. */
export function connectionsView(productId: string | null, env: Record<string, string | undefined> = process.env): ConnectionView[] {
  return (['imap', 'github', 'stripe', 'github_write', 'plausible'] as const).map(service => {
    const k = productId ? readOutsideKey(productId, service, env) : null
    const envProblem = envKeyProblem(service, env)
    const envName = ENV_NAMES[service]
    const fromEnv = !!envName && !!(env[envName] ?? '').trim() && !envProblem
    const c = k?.config ?? {}
    const detail = service === 'imap' ? (c.address ?? null)
      : service === 'github' ? (c.repo ? `github.com/${c.repo}${k?.secret ? '' : ' · no token (public repo)'}` : null)
      : service === 'github_write' ? (c.repo ? `github.com/${c.repo}` : null)
      : service === 'plausible' ? (c.site ? `${c.site}${c.host && c.host !== PLAUSIBLE_HOST ? ` on ${c.host}` : ''}` : null)
      : service === 'stripe' ? (k?.secret ? (isTestKey(k.secret) ? 'test data' : 'live data') : null)
      : null
    const connected = !!k && (service === 'github' ? !!c.repo || !!k.secret : service === 'plausible' ? !!k.secret && !!c.site : !!k.secret)
    return { service, name: SERVICE_NAMES[service], connected, detail, fromEnv, envProblem: envProblem ? `${envName} isn’t used: ${envProblem}` : null }
  })
}

// ---- the checks at Connect (D80, D81) ------------------------------------------------------

// The shape checks live in ./key-shapes.ts, shared with the key file's env overrides (review 6b).
export { CLASSIC_TOKEN_REFUSED, GITHUB_TOKEN_SHAPE, SECRET_KEY_REFUSED, STRIPE_KEY_SHAPE, githubTokenProblem, isTestKey, stripeKeyProblem } from './key-shapes'

/** "owner/repo" from what was typed or a remote URL (https, ssh or git@); null when it isn't one. */
export function parseRepo(text: string): string | null {
  const t = text.trim().replace(/\.git$/, '').replace(/\/+$/, '')
  const m = t.match(/^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/|github\.com\/)?([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100})$/)
  if (!m || m[2] === '.' || m[2] === '..') return null
  return `${m[1]}/${m[2]}`
}

// ---- the Support inbox (D76) --------------------------------------------------------------

export { IMAP_PROVIDERS, type ImapProvider } from './connections-text'
import { IMAP_PROVIDERS, type ImapProvider } from './connections-text'

export const MICROSOFT_REFUSED = 'Microsoft needs a sign-in MarkOS doesn’t support yet. Forward support mail to a mailbox with app passwords, or paste emails.'

const MICROSOFT = /(^|\.)(outlook\.com|hotmail\.com|live\.com|msn\.com|office365\.com|outlook\.office365\.com)$/i

/** A Microsoft mailbox (which allows only its own sign-in): by address or by server name. */
export function isMicrosoft(address: string, host: string): boolean {
  const domain = address.split('@')[1] ?? ''
  return MICROSOFT.test(domain) || MICROSOFT.test(host)
}

/** A server name MarkOS may connect to: letters, digits, dots and dashes, never a URL or a port. */
export const hostOk = (h: string) => /^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9-]{0,62}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,62}[A-Za-z0-9])?)+$/.test(h)
export const addressOk = (a: string) => /^[^\s@<>"]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,}$/.test(a)

// ---- the founder's clicks ------------------------------------------------------------------

export type ConnectResult = { ok: true; text: string } | { ok: false; error: string }

async function productExists(productId: string): Promise<boolean> {
  const { data } = await db().from('products').select('id').eq('id', productId).maybeSingle()
  return !!data
}

/**
 * Connect: checks what was typed, by code, and saves it. Nothing is read from the service here
 * (Test does that). Returns code's words; never echoes the key.
 */
export async function connectService(productId: string, service: ConnectService, body: Record<string, unknown>): Promise<ConnectResult> {
  if (!(await productExists(productId))) return { ok: false, error: 'Pick a product first.' }
  const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
  if (service === 'stripe') {
    const key = str(body.key)
    const problem = stripeKeyProblem(key)
    if (problem) return { ok: false, error: problem }
    writeOutsideKey(productId, 'stripe', { secret: key, config: {} }, nowIso())
    return { ok: true, text: `Connected${isTestKey(key) ? ' (test data)' : ''}. MarkOS reads it tonight, or when you press Refresh now.` }
  }
  if (service === 'plausible') {
    // 7c-3 (D108): the site as Plausible names it, a Stats API key (or MARKOS_PLAUSIBLE_KEY), and
    // for a self-hosted Plausible its public https address. Words by code; nothing typed is echoed.
    const site = str(body.site).toLowerCase()
    const siteProblem = plausibleSiteProblem(site)
    if (siteProblem) return { ok: false, error: siteProblem }
    const host = plausibleHost(str(body.host))
    if ('error' in host) return { ok: false, error: host.error }
    const key = str(body.key)
    const fromEnv = !key && !!(process.env.MARKOS_PLAUSIBLE_KEY ?? '').trim() && !envKeyProblem('plausible')
    if (!fromEnv) {
      const problem = plausibleKeyProblem(key)
      if (problem) return { ok: false, error: problem }
    }
    writeOutsideKey(productId, 'plausible', { secret: fromEnv ? null : key, config: { site, host: host.host } }, nowIso())
    // Nothing is read here (fix round 1, review F6): the toast says what was saved, not that it works.
    return { ok: true, text: `Saved for ${site}. MarkOS reads its numbers tonight, or when you press Refresh now; Test checks the key now. The team sees numbers only.` }
  }
  if (service === 'github_write') {
    // 7b-3 (D105): fine-grained only, for this product's one repo (typed, or read from its folder).
    const token = str(body.token)
    const problem = githubWriteTokenProblem(token)
    if (problem) return { ok: false, error: problem }
    const typed = str(body.repo)
    let repo = typed ? parseRepo(typed) : null
    if (typed && !repo) return { ok: false, error: 'Type the repo as owner/name, for example you/app.' }
    if (!repo) {
      const { repoFromProductFolder } = await import('./connectors/repo-origin')
      const found = await repoFromProductFolder(productId)
      if (!found.repo) return { ok: false, error: found.why }
      repo = found.repo
    }
    writeOutsideKey(productId, 'github_write', { secret: token, config: { repo } }, nowIso())
    return { ok: true, text: `Connected for ${repo}. Press Test: MarkOS checks it can see the repo and its main branch. Nothing is written until you click Open pull request on a change.` }
  }
  if (service === 'github') {
    const token = str(body.token)
    const problem = githubTokenProblem(token)
    if (problem) return { ok: false, error: problem }
    const typed = str(body.repo)
    let repo = typed ? parseRepo(typed) : null
    if (typed && !repo) return { ok: false, error: 'Type the repo as owner/name, for example you/app.' }
    if (!repo) {
      const { repoFromProductFolder } = await import('./connectors/repo-origin')
      const found = await repoFromProductFolder(productId)
      if (!found.repo) return { ok: false, error: found.why }
      repo = found.repo
    }
    writeOutsideKey(productId, 'github', { secret: token || null, config: { repo } }, nowIso())
    return { ok: true, text: `Connected to github.com/${repo}. MarkOS reads it tonight, or when you press Refresh now.` }
  }
  // The Support inbox.
  const provider = (str(body.provider) || 'other') as ImapProvider
  if (!Object.hasOwn(IMAP_PROVIDERS, provider)) return { ok: false, error: 'Pick your mail provider.' }
  const address = str(body.address)
  const password = typeof body.password === 'string' ? body.password : ''
  const host = provider === 'other' ? str(body.host).toLowerCase() : IMAP_PROVIDERS[provider].host
  if (!addressOk(address)) return { ok: false, error: 'Type the inbox’s email address.' }
  if (isMicrosoft(address, host)) return { ok: false, error: MICROSOFT_REFUSED }
  if (!hostOk(host)) return { ok: false, error: 'Type the mail server’s name, for example imap.example.com.' }
  if (!password || password.length > 512) return { ok: false, error: 'Paste the app password.' }
  // The same mailbox again (a new app password after an outage, say: review 6b round 2) keeps its
  // place and when you first connected it, so mail that came in meanwhile is sorted, not set aside
  // as "from before you connected". The place is used only while the server's UIDVALIDITY matches
  // (imap.ts). Only a new address or server is a fresh connect.
  const prior = readOutsideKey(productId, 'imap')?.config
  const same = !!prior && String(prior.address ?? '').toLowerCase() === address.toLowerCase() && String(prior.host ?? '').toLowerCase() === host
  writeOutsideKey(productId, 'imap', { secret: password, config: { provider, address, host } }, nowIso())
  const { data: was } = same ? await db().from('support_inbox_state').select('connected_at').eq('product_id', productId).maybeSingle() : { data: null }
  // Either way, the health starts afresh: no old failures keep the trouble alarm on.
  const { error: stateError } = was?.connected_at
    ? await db().from('support_inbox_state').update({ failures: 0, failing_since: null, last_error: null }).eq('product_id', productId)
    : await db().from('support_inbox_state').upsert({
      product_id: productId, uidvalidity: null, last_uid: null, last_ok_at: null, failures: 0, failing_since: null, last_error: null, connected_at: nowIso(),
      stuck_uid: null, stuck_tries: 0,
    })
  if (stateError) return { ok: false, error: 'MarkOS saved the key but couldn’t reset the inbox’s place. Press Connect again.' }
  // Connect inbox is Support's first click (6b-1, D72): a Support still waiting turns on. One you
  // turned off yourself stays off.
  const { connectSupport } = await import('./seats')
  await connectSupport()
  return { ok: true, text: 'Connected. Press Test to sign in and read the last 7 days. Nothing in your inbox is changed.' }
}

/** Disconnect: removes the key from this computer. A key from the environment stays (it isn't MarkOS's to remove). */
export async function disconnectService(productId: string, service: ConnectService): Promise<ConnectResult> {
  const had = deleteOutsideKey(productId, service)
  if (!had && hasOutsideKey(productId, service)) return { ok: false, error: `${SERVICE_NAMES[service]} is set by ${ENV_NAMES[service] ?? 'an environment variable'} in .env.local. Remove it there.` }
  // Disconnect inbox (6b-2): with no inbox left on any product, Support goes back to waiting, off.
  if (service === 'imap' && had) {
    // The inbox's place and health go with the key (review 6b): no trouble alarm for an inbox you removed.
    await db().from('support_inbox_state').delete().eq('product_id', productId)
    const { data: products } = await db().from('products').select('id')
    if (!(products ?? []).some(p => hasOutsideKey(p.id as string, 'imap'))) {
      const { disconnectSupport } = await import('./seats')
      await disconnectSupport()
    }
  }
  if (service === 'github_write' && had) return { ok: true, text: 'Disconnected. The write access was removed from this computer, and no change can open a pull request until you connect it again.' }
  return { ok: true, text: had ? 'Disconnected. The key was removed from this computer.' : 'It wasn’t connected.' }
}

/** What Test says after reading the inbox (6b-2). */
export const inboxTestText = (n: number) => `Read ${n} message${n === 1 ? '' : 's'} from the last 7 days. Nothing in your inbox was changed.`

/**
 * Test: signs in or reads once, by code, and says what happened in code's words. The Support inbox
 * reads the last 7 days without changing anything (./support/imap.ts); GitHub and Stripe read their
 * numbers once (./connectors). Never echoes a key or the service's own error text.
 */
export async function testService(productId: string, service: ConnectService): Promise<ConnectResult> {
  if (!hasOutsideKey(productId, service)) return { ok: false, error: `${SERVICE_NAMES[service]} isn’t connected.` }
  if (service === 'imap') {
    const { InboxError, readInbox } = await import('./support/imap')
    try {
      const r = await readInbox(productId, { testOnly: true })
      return { ok: true, text: inboxTestText(r.read) }
    } catch (err) {
      return { ok: false, error: err instanceof InboxError ? err.message : 'MarkOS couldn’t read the inbox.' }
    }
  }
  // The AI Engineer's write access (7b-3, D105): GETs only, by lib/engineer/open-pr.ts.
  if (service === 'github_write') {
    const { checkWriteAccess } = await import('@/lib/engineer/open-pr')
    return checkWriteAccess(productId)
  }
  // GitHub and Stripe (6b-3), and Plausible (7c-3): one read now, kept as the latest snapshot.
  const { readConnection, githubLine, plausibleLine, stripeLine } = await import('./connectors/snapshots')
  const snap = await readConnection(productId, service)
  if (!snap) return { ok: false, error: `${SERVICE_NAMES[service]} isn’t connected.` }
  if (snap.error) return { ok: false, error: snap.error }
  const line = service === 'github' ? githubLine(snap, true) : service === 'stripe' ? stripeLine(snap, true) : plausibleLine(snap, true)
  return { ok: true, text: line.replace(/\n/g, ' ') }
}
