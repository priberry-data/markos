// The morning brief, emailed to your own address (Slice 2 step 5, design gap A). Off by default.
//
// Who it goes to is decided by your clicks only:
//   - startVerification(address) is the one function that takes an address. It is called from
//     POST /api/brief-email, which the local guard covers (same origin plus this boot's nonce).
//     It emails a confirm link with no company data; at most 3 a day, by the app's clock.
//   - The link is http://localhost:<port>/brief-email/confirm#t=<token>. The token sits after
//     `#`, so it never reaches a server log, a request line or a Referer, and a mail app that
//     opens links ahead of you confirms nothing (a GET never writes).
//   - confirmVerification(token) runs on your Confirm click on that page. Only the token's
//     sha256 is stored; it must be unused, unexpired and bound to the address still saved, and
//     the comparison is timing-safe. Ten wrong tries lock that link for good (a new link starts
//     at zero, and there are at most 3 new links a day, so at most 30 tries a day).
//   - sendMorningEmail(nightId) takes no address: it reads the confirmed row itself. A night,
//     and so any model, can't choose the recipient.
//
// The email is built only by code: the headline, up to 3 decisions with their recommendations,
// how many drafts wait, whether the night finished, and (Slice 3b-6, D10) "Waiting over a day":
// up to 3 questions and gap cards open for 24 hours or more, each listed in one email only. Any line that shares 40 characters with
// text marked as a customer's (the last 14 days: see lib/company/marked-text.ts) or holds
// something key-shaped, or one of this install's own secret values, is replaced by "Open MarkOS
// to read this". Links go to fixed pages on this computer only. One email per night at most;
// a failed send isn't retried, and the error shows in Settings.
//
// Paused: nothing is sent. Away: it is sent, with a "while you're away" line. Keep everything on
// this computer: nothing is sent and no address can be confirmed. Only scheduled nights send it;
// after Run now you're already at the computer.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { db } from '@/lib/db'
import { escapeHtml, sendEmail } from '@/lib/api/resend'
import { holdState, isPaused, PausedError } from '@/lib/company/controls'
import { inboxItems } from '@/lib/engine/execs/inbox'
import type { MorningBrief } from '@/lib/engine/schemas'
import { readLocalToken } from '@/lib/utils/local-guard'
import { nowIso, nowMs } from '@/lib/utils/clock'
import { keepEverythingLocal } from './privacy'
import { hideSecrets, holdsSecret, liveSecrets } from './secret-scan'
import { markedTexts, sharesMarkedText } from './marked-text'
import { seatName } from '@/lib/ui/seats'
import { outboxAfterSend, outboxClaim } from './outbox'

export { LOOKBACK_DAYS, SHARED_CHARS, sharesMarkedText } from './marked-text'

export const MAX_STARTS_PER_DAY = 3
export const TOKEN_HOURS = 24
export const MAX_FAILED_CONFIRMS = 10
export const MAX_DECISIONS = 3
/** "Waiting over a day" (3b-6): at most this many, open at least WAITING_HOURS by the app clock. */
export const MAX_WAITING = 3
export const WAITING_HOURS = 24
export const WAITING_TITLE = 'Waiting over a day'
export const HIDDEN_LINE = 'Open MarkOS to read this'
export const LINK_REMOVED = '(link removed)'
/**
 * A web address in text a model wrote (the email's only links are its own fixed ones): any
 * `scheme://...` (no word boundary first, so "foohttps://x" is caught), `www.` with something
 * after it ("the www. prefix" is left alone), or a bare `label.tld[/path]` whose tld has 2 or
 * more letters ("evil.com/login", "bit.ly/abc", "t.co/x"; never "e.g." or "v1.2"). A word like
 * "Node.js" is removed too: better a word too many than a link.
 */
const WEB_ADDRESS = new RegExp([
  '[a-z][a-z0-9+.-]*:\\/\\/[^\\s<>"]*',
  'www\\.[^\\s<>"]+',
  '(?<![\\w.-])[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\\.[a-z0-9-]+)*\\.[a-z]{2,}(?![\\w-])(?:\\/[^\\s<>"]*)?',
].join('|'), 'gi')
/** Punctuation that ends a sentence, not the address: left outside the replacement. */
const TRAILING = /[.,;:!?)]+$/
/** Text a model wrote, with every web address replaced by LINK_REMOVED. Pure. */
export function withoutLinks(text: string): string {
  return text.replace(WEB_ADDRESS, m => {
    const tail = TRAILING.exec(m)?.[0] ?? ''
    return tail.length === m.length ? m : `${LINK_REMOVED}${tail}`
  })
}
export const CONFIRM_PATH = '/brief-email/confirm'
/** The only pages the morning email links to. */
export const EMAIL_LINKS = [
  { path: '/', label: 'Today' },
  { path: '/review', label: 'Review drafts' },
  { path: '/what-happened', label: 'What happened' },
] as const
/** "Waiting over a day" links to Today (above) and to your asks, only when it lists something. */
export const WAITING_LINK = { path: '/asks', label: 'Your asks' } as const
export const BRIEF_SUBJECT = 'Your MarkOS morning brief'
export const CONFIRM_SUBJECT = 'Confirm your address for MarkOS'
export const AWAY_LINE = 'While you’re away: posts and emails wait for you. This is the one email MarkOS sends you each morning.'

const HOUR = 3600_000
const DRAFT_KINDS = new Set(['posts', 'outreach', 'pitches', 'customer_emails'])
const TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/
const LOCAL_PART = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+$/
const DOMAIN_LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/

export class BriefEmailError extends Error {
  constructor(message: string, readonly status = 400) { super(message) }
}

// ── Small pure helpers ─────────────────────────────────────────────────────

/** The port the founder's MarkOS answers on: MARKOS_PORT (a second install), else 3001. */
export function appPort(env: Record<string, string | undefined> = process.env): number {
  const n = Number(env.MARKOS_PORT)
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : 3001
}

export function appBase(env: Record<string, string | undefined> = process.env): string {
  return `http://localhost:${appPort(env)}`
}

/**
 * One address, or a BriefEmailError. At most 254 characters, exactly one @ with something on
 * both sides and a dot after it, and none of , ; < > or any whitespace (CR and LF included), so
 * it can only ever name one recipient. The two halves are then checked against allow-lists.
 */
export function checkAddress(raw: unknown): string {
  const bad = (why: string) => new BriefEmailError(why)
  if (typeof raw !== 'string' || raw.length === 0) throw bad('Type your email address.')
  if (raw.length > 254) throw bad('That address is too long.')
  if (/[\s,;<>]/.test(raw)) throw bad('Type one address only, with no spaces, commas or angle brackets.')
  const parts = raw.split('@')
  if (parts.length !== 2) throw bad('An address has exactly one @.')
  const [local, domain] = parts
  if (!local || !domain || !domain.includes('.') || domain.startsWith('.') || domain.endsWith('.')) throw bad('That doesn’t look like an email address.')
  // An allow-list, not a deny-list: no control characters, quotes, backslashes or brackets.
  if (!LOCAL_PART.test(local) || local.length > 64 || !domain.split('.').every(l => DOMAIN_LABEL.test(l))) {
    throw bad('That doesn’t look like an email address.')
  }
  return raw
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

function resendReady(env: Record<string, string | undefined> = process.env): boolean {
  return Boolean(env.RESEND_API_KEY?.trim() && env.RESEND_FROM_EMAIL?.trim())
}

export interface MorningEmailInput {
  brief: MorningBrief | null
  /** The night's status: completed, partial, failed or cancelled. */
  nightStatus: string
  /** Why the night stopped, when it did. */
  stoppedBecause: string | null
  /** "Step: what failed", for each failed step. */
  failedSteps: string[]
  draftsWaiting: number
  away: boolean
  /** http://localhost:<port> */
  base: string
  /** Text marked as a customer's, from the last 14 days. */
  marked: string[]
  /** This install's own secret values. */
  secrets: string[]
  /**
   * The night's brief decisions still waiting, from the decisions table (lib/company/decisions.ts).
   * When given, they replace the brief's own list; marked ones never reach the email.
   */
  decisions?: Array<{ question: string; recommendation: string; tainted: boolean }>
  /**
   * Questions and gap cards open for a day or more and not in an earlier email (3b-6). The
   * question and the seat only; a marked one shows as HIDDEN_LINE.
   */
  waiting?: Array<{ question: string; seat: string | null; tainted: boolean }>
  /** Support's alarms (6b-2, D78): code-written lines only, never a customer's words. */
  supportAlarms?: string[]
}

export interface BuiltEmail { subject: string; html: string; text: string }

/** The morning email, built by code only. Pure. */
export function buildMorningEmail(input: MorningEmailInput): BuiltEmail {
  const isMarked = sharesMarkedText(input.marked)
  const safe = (line: string) => (holdsSecret(line, input.secrets) || isMarked(line) ? HIDDEN_LINE : line)
  const one = (s: unknown) => (typeof s === 'string' ? s.replace(/\s+/g, ' ').trim() : '')
  // Model-written text (the headline, decisions, questions) never carries a link of its own.
  const written = (s: unknown) => withoutLinks(one(s))

  const headline = safe(written(input.brief?.headline) || 'Last night’s shift left no brief.')
  const unfinished = ['partial', 'failed', 'cancelled'].includes(input.nightStatus)
  const why = written(input.stoppedBecause) || written(input.failedSteps[0]) || 'What happened has the details.'
  const failure = unfinished ? safe(`The night shift didn’t finish: ${why}`) : null
  const alarms = (input.supportAlarms ?? []).map(a => safe(one(a))).filter(Boolean)
  const source = input.decisions ? input.decisions.filter(d => !d.tainted) : (input.brief?.top_decisions ?? [])
  const decisions = source.slice(0, MAX_DECISIONS)
    // A question with nothing recommended shows as the question alone (never "Recommended: ").
    .map(d => ({ question: safe(written(d?.question)), recommendation: one(d?.recommendation) ? safe(`Recommended: ${written(d?.recommendation)}`) : '' }))
    .filter(d => d.question)
  const waiting = (input.waiting ?? []).slice(0, MAX_WAITING).map(w => {
    const question = w.tainted ? HIDDEN_LINE : safe(written(w.question))
    return question ? `${question} (${seatName(w.seat) ?? 'Chief of Staff'})` : ''
  }).filter(Boolean)
  const waitingLink = `${input.base}${WAITING_LINK.path}`
  const n = Math.max(0, Math.floor(input.draftsWaiting))
  const drafts = n === 0 ? 'No drafts are waiting for you.' : `${n} draft${n === 1 ? ' is' : 's are'} waiting for your review.`
  const links = EMAIL_LINKS.map(l => ({ label: l.label, url: `${input.base}${l.path}` }))
  const footer = 'Open these links on the computer running MarkOS. This email goes only to you; turn it off in MarkOS under Settings, Connections.'

  const text = [
    headline,
    ...(failure ? ['', failure] : []),
    ...(input.away ? ['', AWAY_LINE] : []),
    ...(alarms.length ? ['', ...alarms] : []),
    ...(decisions.length ? ['', 'Decisions for you:', ...decisions.flatMap(d => [`- ${d.question}`, ...(d.recommendation ? [`  ${d.recommendation}`] : [])])] : []),
    ...(waiting.length ? ['', `${WAITING_TITLE}:`, ...waiting.map(w => `- ${w}`), `${WAITING_LINK.label}: ${waitingLink}`] : []),
    '',
    drafts,
    '',
    ...links.map(l => `${l.label}: ${l.url}`),
    '',
    footer,
  ].join('\n')

  const p = (s: string, style = '') => `<p style="margin: 0 0 14px; line-height: 1.6;${style}">${escapeHtml(s)}</p>`
  const html = `<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; color: #1a1a2e; background: #ffffff; margin: 0; padding: 0;">
  <div style="max-width: 600px; margin: 0 auto; padding: 32px 24px;">
    ${p(headline, ' font-size: 18px; font-weight: 600;')}
    ${failure ? p(failure, ' color: #a12020;') : ''}
    ${input.away ? p(AWAY_LINE) : ''}
    ${alarms.map(a => p(a, ' color: #a12020;')).join('')}
    ${decisions.length ? `${p('Decisions for you:', ' font-weight: 600;')}<ul style="margin: 0 0 14px; padding-left: 20px;">${decisions.map(d => `<li style="margin: 0 0 8px; line-height: 1.6;">${escapeHtml(d.question)}${d.recommendation ? `<br>${escapeHtml(d.recommendation)}` : ''}</li>`).join('')}</ul>` : ''}
    ${waiting.length ? `${p(`${WAITING_TITLE}:`, ' font-weight: 600;')}<ul style="margin: 0 0 14px; padding-left: 20px;">${waiting.map(w => `<li style="margin: 0 0 8px; line-height: 1.6;">${escapeHtml(w)}</li>`).join('')}</ul><p style="margin: 0 0 14px; line-height: 1.6;"><a href="${escapeHtml(waitingLink)}" style="color: #3b33c4;">${escapeHtml(WAITING_LINK.label)}</a></p>` : ''}
    ${p(drafts)}
    <p style="margin: 0 0 14px; line-height: 1.6;">${links.map(l => `<a href="${escapeHtml(l.url)}" style="color: #3b33c4;">${escapeHtml(l.label)}</a>`).join(' · ')}</p>
    ${p(footer, ' color: #555566; font-size: 14px;')}
  </div>
</body>
</html>`
  return { subject: BRIEF_SUBJECT, html, text }
}

/** The confirm email: fixed text and the link, nothing about the company. Pure. */
export function buildConfirmEmail(link: string): BuiltEmail {
  const lines = [
    'Someone asked MarkOS to send its morning brief to this address.',
    'If it was you, open this link on the computer running MarkOS and press Confirm. It works once, for 24 hours, and only on that computer:',
    link,
    'If it wasn’t you, ignore this email. Nothing more will be sent.',
  ]
  const html = `<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; color: #1a1a2e; background: #ffffff; margin: 0; padding: 0;">
  <div style="max-width: 600px; margin: 0 auto; padding: 32px 24px;">
    <p style="margin: 0 0 14px; line-height: 1.6;">${escapeHtml(lines[0])}</p>
    <p style="margin: 0 0 14px; line-height: 1.6;">${escapeHtml(lines[1])}</p>
    <p style="margin: 0 0 14px; line-height: 1.6;"><a href="${escapeHtml(link)}" style="color: #3b33c4;">${escapeHtml(link)}</a></p>
    <p style="margin: 0 0 14px; line-height: 1.6;">${escapeHtml(lines[3])}</p>
  </div>
</body>
</html>`
  return { subject: CONFIRM_SUBJECT, html, text: lines.join('\n\n') }
}

// ── The saved row ──────────────────────────────────────────────────────────

interface Row { address: string | null; verified_at: string | null; enabled: boolean }

async function readRow(): Promise<Row | null> {
  const { data, error } = await db().from('brief_email').select('address, verified_at, enabled').eq('id', 1).maybeSingle()
  if (error) throw new Error(`Could not read the morning email setting: ${error.message}`)
  return (data as Row | null) ?? null
}

async function writeRow(fields: Partial<Row>): Promise<void> {
  const { error } = await db().from('brief_email').upsert({ id: 1, ...fields, updated_at: nowIso() }, { onConflict: 'id' })
  if (error) throw new Error(`Could not save the morning email setting: ${error.message}`)
}

/** Every unused link stops working (kept, marked used, so the 3-a-day count still sees it). */
async function retireLinks(): Promise<void> {
  const { error } = await db().from('brief_email_tokens').update({ used_at: nowIso() }).is('used_at', null)
  if (error) throw new Error(`Could not retire the old confirm links: ${error.message}`)
}

// ── Your clicks ────────────────────────────────────────────────────────────

/**
 * Your click on "Send a confirm email" in Settings. Saves the address (not confirmed, not on),
 * retires earlier links and emails a new one. The only function that takes an address.
 */
export async function startVerification(address: unknown): Promise<{ ok: true; address: string }> {
  const to = checkAddress(address)
  if (keepEverythingLocal()) throw new BriefEmailError('Off while everything stays on this computer.', 409)
  if (await isPaused()) throw new PausedError('Paused: nothing is sent. Press Resume first.')
  if (!resendReady()) throw new BriefEmailError('Set up Resend first: add RESEND_API_KEY and RESEND_FROM_EMAIL to .env.local, then restart MarkOS.', 409)

  // The 3-a-day count, retiring older links and the new link happen in one locked step
  // (brief_email_add_link), so clicks at the same moment can't get past the limit.
  const token = randomBytes(32).toString('base64url')
  const created = nowMs()
  const { data: added, error } = await db().rpc('brief_email_add_link', {
    p_hash: hashToken(token), p_address: to,
    p_now: new Date(created).toISOString(), p_expires: new Date(created + TOKEN_HOURS * HOUR).toISOString(),
    p_max: MAX_STARTS_PER_DAY,
  })
  if (error) throw new Error(`Could not make a confirm link: ${error.message}`)
  if (added !== true) throw new BriefEmailError(`MarkOS sends at most ${MAX_STARTS_PER_DAY} confirm emails a day. Try again tomorrow.`, 429)
  await writeRow({ address: to, verified_at: null, enabled: false })

  const mail = buildConfirmEmail(`${appBase()}${CONFIRM_PATH}#t=${token}`)
  // The outbox ledger (Slice 4b-3): keyed by this link (its hash), never the address.
  const sendKey = `email:confirm:${hashToken(token).slice(0, 24)}`
  await outboxClaim(sendKey, 'email_confirm', null, 'your own address')
  const sent = await sendEmail({ to, subject: mail.subject, html: mail.html, text: mail.text })
  await outboxAfterSend(sendKey, 'email_confirm', sent)
  if (sent.error) throw new BriefEmailError(`The confirm email didn’t go out: ${hideSecrets(sent.error).slice(0, 300)}`, 502)
  return { ok: true, address: to }
}

/** Your click on Confirm, on the page the link opens. */
export async function confirmVerification(token: unknown): Promise<{ ok: true; address: string }> {
  if (typeof token !== 'string' || !TOKEN_SHAPE.test(token)) {
    throw new BriefEmailError('This link isn’t complete. Open it again from the email, on the computer running MarkOS.')
  }
  if (keepEverythingLocal()) throw new BriefEmailError('Off while everything stays on this computer.', 409)
  const row = await readRow()
  const notHere = new BriefEmailError('This link isn’t for this MarkOS. Open it on the computer running the MarkOS that sent it.', 404)
  if (!row?.address) throw notHere

  // The one live link for the address still saved (a new start retires the others).
  const { data: live, error } = await db().from('brief_email_tokens')
    .select('id, token_hash, address, expires_at, failed_attempts')
    .eq('address', row.address).is('used_at', null)
    .order('created_at', { ascending: false }).limit(1).maybeSingle()
  if (error) throw new Error(`Could not check the link: ${error.message}`)
  if (live && Number(live.failed_attempts) >= MAX_FAILED_CONFIRMS) {
    throw new BriefEmailError('Too many wrong tries. Send a new confirm email from Settings.', 429)
  }

  const given = Buffer.from(hashToken(token), 'hex')
  const match = Boolean(live) && timingSafeEqual(Buffer.from(String(live!.token_hash), 'hex'), given)
  if (!match) {
    if (live) {
      await db().rpc('brief_email_wrong_try', { p_id: live.id })
    }
    // Why, for the message only: the hash is looked up, never the token.
    const { data: old } = await db().from('brief_email_tokens').select('address, used_at').eq('token_hash', given.toString('hex')).maybeSingle()
    if (!old) throw notHere
    if (old.address !== row.address) throw new BriefEmailError('The address changed since this link was sent. Use the newest confirm email.', 410)
    throw new BriefEmailError('This link was already used, or a newer one replaced it. Send a new confirm email from Settings.', 410)
  }
  if (Date.parse(String(live!.expires_at)) <= nowMs()) {
    throw new BriefEmailError('This link has expired. Send a new confirm email from Settings.', 410)
  }

  const at = nowIso()
  const { data: used, error: useErr } = await db().from('brief_email_tokens').update({ used_at: at }).eq('id', live!.id).is('used_at', null).select('id')
  if (useErr) throw new Error(`Could not use the link: ${useErr.message}`)
  if (!used?.length) throw new BriefEmailError('This link was already used. Send a new confirm email from Settings.', 410)
  const { data: on, error: onErr } = await db().from('brief_email')
    .update({ verified_at: at, enabled: true, updated_at: at }).eq('id', 1).eq('address', live!.address).select('id')
  if (onErr) throw new Error(`Could not turn the morning email on: ${onErr.message}`)
  if (!on?.length) throw new BriefEmailError('The address changed since this link was sent. Use the newest confirm email.', 410)
  return { ok: true, address: String(live!.address) }
}

/** Your click on "Turn off": no more emails. The address stays, so you can confirm it again. */
export async function turnOff(): Promise<{ ok: true }> {
  await writeRow({ enabled: false, verified_at: null })
  await retireLinks()
  return { ok: true }
}

/** Your click on "Forget this address": off, and the address is cleared. */
export async function forgetAddress(): Promise<{ ok: true }> {
  await writeRow({ address: null, enabled: false, verified_at: null })
  await retireLinks()
  return { ok: true }
}

// ── After a scheduled night ────────────────────────────────────────────────

export type SendOutcome =
  | { status: 'off' | 'manual' | 'already' }
  | { status: 'skipped'; reason: string }
  | { status: 'sent'; id: string | null }
  | { status: 'failed'; error: string }

async function draftsWaiting(): Promise<number> {
  return (await inboxItems()).filter(i => DRAFT_KINDS.has(i.kind)).reduce((n, i) => n + i.count, 0)
}

/** The once-per-night claim. False when this night already has its row. */
async function claim(nightId: string, status: 'sending' | 'skipped', error: string | null = null): Promise<boolean> {
  const { data, error: e } = await db().from('brief_email_sends')
    .upsert({ night_id: nightId, at: nowIso(), status, error }, { onConflict: 'night_id', ignoreDuplicates: true })
    .select('night_id')
  if (e) throw new Error(`Could not record the morning email: ${e.message}`)
  return (data ?? []).length > 0
}

/**
 * After a night finishes (lib/engine/execs/night.ts). Takes no address: it reads the confirmed
 * row. Never throws and never changes the night; the outcome goes to brief_email_sends.
 */
export async function sendMorningEmail(nightId: string): Promise<SendOutcome> {
  let claimed = false
  // "Waiting over a day" items recorded as listed before the send; taken back if it fails.
  let listed: string[] = []
  let delivered = false
  try {
    const row = await readRow()
    if (!row?.enabled || !row.verified_at || !row.address) return { status: 'off' }
    const { data: night, error } = await db().from('nights').select('id, trigger, status, brief, paused_reason, log').eq('id', nightId).maybeSingle()
    if (error) throw new Error(`Could not read the night: ${error.message}`)
    if (!night) return { status: 'off' }
    // A night picked up after MarkOS closed (trigger 'resume') is the scheduled night, carried on.
    if (night.trigger !== 'schedule' && night.trigger !== 'resume') return { status: 'manual' }

    const hold = await holdState()
    const skip = keepEverythingLocal() ? 'Off while everything stays on this computer.'
      : !resendReady() ? 'Resend isn’t set up, so nothing was sent.'
      : hold.hold.kind === 'paused' ? 'Paused: nothing is sent.'
      : null
    if (skip) {
      return (await claim(nightId, 'skipped', skip)) ? { status: 'skipped', reason: skip } : { status: 'already' }
    }
    if (!(await claim(nightId, 'sending'))) return { status: 'already' }
    claimed = true

    const log = (Array.isArray(night.log) ? night.log : []) as Array<{ step?: string; status?: string; detail?: string }>
    const { alarmLines, supportAlarms } = await import('./support/alarms')
    const [marked, drafts, waiting, overADay, alarms] = await Promise.all([markedTexts(), draftsWaiting(), nightDecisions(nightId), waitingOverADay(nightId), supportAlarms().then(alarmLines)])
    const build = (overADayItems: typeof overADay) => buildMorningEmail({
      brief: (night.brief as MorningBrief | null) ?? null,
      nightStatus: String(night.status),
      stoppedBecause: (night.paused_reason as string | null) ?? null,
      failedSteps: log.filter(l => l.status === 'failed').map(l => `${l.step ?? 'A step'}: ${l.detail ?? 'failed'}`),
      draftsWaiting: drafts,
      away: hold.holdsSends,
      base: appBase(),
      marked,
      secrets: liveSecrets(process.env, readLocalToken()),
      decisions: waiting ?? undefined,
      waiting: overADayItems,
      supportAlarms: alarms,
    })
    let mail = build(overADay)
    // Pause pressed while the email was being put together still holds it.
    if (await isPaused()) {
      const reason = 'Paused: nothing is sent.'
      await db().from('brief_email_sends').update({ status: 'skipped', error: reason }).eq('night_id', nightId)
      return { status: 'skipped', reason }
    }
    // Each item in "Waiting over a day" goes in one email only: it is recorded as listed before
    // the send (on conflict do nothing) and taken back if the send fails. If it can't be
    // recorded, the email goes without the section rather than list it twice.
    if (overADay.length) {
      const at = nowIso()
      const { data: rows, error: listedErr } = await db().from('brief_email_waiting')
        .upsert(overADay.map(w => ({ decision_id: w.id, night_id: nightId, at })), { onConflict: 'decision_id', ignoreDuplicates: true })
        .select('decision_id')
      if (listedErr) {
        console.error('[morning email] could not record the waiting items:', hideSecrets(listedErr.message).slice(0, 300))
        mail = build([])
      } else {
        listed = (rows ?? []).map(r => String(r.decision_id))
        // An item another send recorded first stays out of this one.
        if (listed.length !== overADay.length) mail = build(overADay.filter(w => listed.includes(w.id)))
      }
    }
    // One recipient, read from the confirmed row; no cc, bcc or reply-to.
    // The outbox ledger (Slice 4b-3): one row per night's email, inside its own row's claim.
    await outboxClaim(`brief:${nightId}`, 'email_brief', nightId, 'your own address')
    const sent = await sendEmail({ to: row.address, subject: mail.subject, html: mail.html, text: mail.text })
    await outboxAfterSend(`brief:${nightId}`, 'email_brief', sent)
    if (sent.error) {
      await unlist(nightId, listed)
      const msg = hideSecrets(sent.error).slice(0, 500)
      await db().from('brief_email_sends').update({ status: 'failed', error: msg }).eq('night_id', nightId)
      return { status: 'failed', error: msg }
    }
    delivered = true
    await db().from('brief_email_sends').update({ status: 'sent', resend_id: sent.id ?? null, error: null }).eq('night_id', nightId)
    return { status: 'sent', id: sent.id ?? null }
  } catch (err) {
    if (!delivered) await unlist(nightId, listed).catch(() => {})
    const msg = hideSecrets((err as Error).message ?? String(err)).slice(0, 500)
    console.error('[morning email]', msg)
    if (claimed) await db().from('brief_email_sends').update({ status: 'failed', error: msg }).eq('night_id', nightId).then(() => {}, () => {})
    return { status: 'failed', error: msg }
  }
}

/**
 * This night's brief decisions still waiting, from the decisions table. Null when the night has
 * none recorded (an older night, or the rows couldn't be read): the brief's own list is used.
 */
async function nightDecisions(nightId: string): Promise<MorningEmailInput['decisions'] | null> {
  try {
    const { data, error } = await db().from('decisions').select('question, options, recommendation, tainted, state, created_at')
      .eq('night_id', nightId).eq('kind', 'brief').order('created_at')
    if (error || !data?.length) return null
    return data.filter(d => d.state === 'open').map(d => {
      const options = Array.isArray(d.options) ? (d.options as unknown[]).map(String) : []
      return { question: String(d.question), recommendation: d.recommendation === null ? '' : options[d.recommendation as number] ?? '', tainted: d.tainted === true }
    })
  } catch {
    return null
  }
}

/** Takes back this night's "listed" rows after a send that didn't go out. */
async function unlist(nightId: string, ids: string[]): Promise<void> {
  if (!ids.length) return
  const { error } = await db().from('brief_email_waiting').delete().eq('night_id', nightId).in('decision_id', ids)
  if (error) console.error('[morning email] could not take back the waiting items:', hideSecrets(error.message).slice(0, 300))
}

/**
 * "Waiting over a day" (3b-6): questions, clarify questions and gap cards still open after
 * WAITING_HOURS by the app clock, not listed in an earlier email, oldest first, at most
 * MAX_WAITING (markos_waiting_decisions leaves the listed ones out in the query, so any number
 * of them never crowds out a new one). Brief decisions are left out: each night withdraws the
 * last night's (D14), and this night's are listed above. Empty when they can't be read, so the
 * email still goes.
 */
async function waitingOverADay(nightId: string): Promise<Array<{ id: string; question: string; seat: string | null; tainted: boolean }>> {
  try {
    const before = new Date(nowMs() - WAITING_HOURS * HOUR).toISOString()
    const { data, error } = await db().rpc('markos_waiting_decisions', { p_before: before, p_night: nightId, p_limit: MAX_WAITING })
    if (error || !Array.isArray(data)) return []
    return (data as Array<{ id: string; question: string; seat: string | null; tainted: boolean }>).slice(0, MAX_WAITING).map(d => ({
      id: String(d.id), question: String(d.question), seat: d.seat ?? null, tainted: d.tainted === true,
    }))
  } catch {
    return []
  }
}

// ── What Settings shows ────────────────────────────────────────────────────

export interface MorningEmailView {
  address: string | null
  /** On: confirmed and sending after each scheduled night. */
  on: boolean
  /** An address is saved and a confirm link is out, not yet used. */
  waiting: boolean
  resendReady: boolean
  keepLocal: boolean
  paused: boolean
  last: { at: string; status: string; error: string | null } | null
}

export async function morningEmailView(): Promise<MorningEmailView> {
  const [row, paused, link, last] = await Promise.all([
    readRow(),
    isPaused(),
    db().from('brief_email_tokens').select('id').is('used_at', null).gt('expires_at', nowIso()).limit(1).maybeSingle(),
    db().from('brief_email_sends').select('at, status, error').order('at', { ascending: false }).limit(1).maybeSingle(),
  ])
  const on = Boolean(row?.enabled && row.verified_at && row.address)
  return {
    address: row?.address ?? null,
    on,
    waiting: !on && Boolean(row?.address) && Boolean(link.data),
    resendReady: resendReady(),
    keepLocal: keepEverythingLocal(),
    paused,
    last: last.data ? { at: String(last.data.at), status: String(last.data.status), error: (last.data.error as string | null) ?? null } : null,
  }
}
