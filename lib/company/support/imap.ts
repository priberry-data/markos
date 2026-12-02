// The Support inbox, read-only (Slice 6b-2, D76). MarkOS's own code reads it; no AI sees the
// connection, the password or the server's words.
//
//   - TLS on connect (port 993), with certificate checks pinned on (rejectUnauthorized: true, so
//     NODE_TLS_REJECT_UNAUTHORIZED=0 can't turn them off). There is no setting to turn them off;
//     only a test can hand in its own certificate authority (setInboxTlsForTests), and that throws
//     outside the test runner. No literal from the server may be larger than the 256 KB asked for
//     (plus framing): a bigger one ends the read.
//   - The mailbox is opened read-only (EXAMINE), and every message is fetched with BODY.PEEK, up
//     to its first 256 KB, so nothing is marked as read. Nothing is ever deleted, moved, copied,
//     flagged or appended: this module calls none of those (a source test pins it), and a scripted
//     server in the tests fails any command outside a short allowlist.
//   - Connect, fetch the new messages (by UIDVALIDITY and the last UID read), log out: no
//     connection is kept between reads, and a read has 30 seconds.
//   - The first read, and a read after the server changed its UIDVALIDITY, reads only the last 7
//     days. A read keeps at most 50 new messages, the OLDEST 50, and the next read continues after
//     them (review 6b: a burst lost the older ones). The place (last_uid) is saved after each
//     message, so a restart mid-batch never reads one twice. Message-ID dedupe drops repeats.
//   - Mail the server received before you pressed Connect (its INTERNALDATE before connected_at)
//     is kept "from before you connected": set aside, never triaged, never counted by the waiting
//     alarm, and you can sort any of it by hand (review 6b). A first read splits by INTERNALDATE
//     (review 6b round 2): mail after Connect is read first, up to 50; up to 50 of the newest from
//     before it are kept set aside in the same read, and older ones are passed over, so they never
//     delay new mail.
//   - No single message can stop the reader (review 6b round 2): header values are made safe
//     before they reach the database (clean-in.ts headerKey), and a message no read can keep stops
//     the read only 3 times; then it is set aside with code's reason and the place moves past it.
//   - Errors are code's own words (inboxErrorText). imapflow's error objects can carry the command
//     that failed, LOGIN included, so they are never logged, stored or shown.
import { ImapFlow, type ImapFlowOptions } from 'imapflow'
import type { ConnectionOptions } from 'node:tls'
import { createHash } from 'node:crypto'
import { db } from '@/lib/db'
import { nowIso, nowMs } from '@/lib/utils/clock'
import { readOutsideKey } from '../outside-keys'
import { receiveMessage } from './messages'
import { SET_ASIDE_NO_SENDER, SET_ASIDE_UNKEPT, SET_ASIDE_UNPARSED, addressOf, subjectText } from './clean-in'

export const IMAP_PORT = 993
export const PEEK_BYTES = 256 * 1024
export const FIRST_READ_DAYS = 7
export const MAX_PER_READ = 50
/** A first read keeps at most this many of the newest from before Connect (set aside); older ones are passed over. */
export const MAX_BEFORE_CONNECT = 50
/** Reads that may fail on one message before it is set aside and the place moves past it. */
export const MAX_KEEP_TRIES = 3
export const READ_LIMIT_MS = 30_000
/** The largest literal the server may send: the 256 KB asked for, and a little framing. */
export const MAX_LITERAL = PEEK_BYTES + 16 * 1024

export { INBOX_ERRORS } from './inbox-text'
import { INBOX_ERRORS } from './inbox-text'

// ---- the test seam ----------------------------------------------------------------------------
const shared = globalThis as { __markosInboxTls?: { ca?: string; port?: number } }

/**
 * Tests only: the scripted server's certificate authority and port. Throws outside the test
 * runner, so no setting, file or environment variable can hand MarkOS another CA.
 */
export function setInboxTlsForTests(tls: { ca?: string; port?: number } | null): void {
  if (!process.env.VITEST) throw new Error('setInboxTlsForTests is for tests only')
  shared.__markosInboxTls = tls ?? undefined
}

/** The code-written text for a failed read. */
export function inboxErrorText(err: unknown): string {
  const e = (err ?? {}) as { authenticationFailed?: boolean; serverResponseCode?: string; code?: string; tlsFailed?: boolean; name?: string }
  const code = String(e.code ?? '')
  if (e.authenticationFailed || /AUTHENTICATIONFAILED|AUTHORIZATIONFAILED/i.test(String(e.serverResponseCode ?? ''))) return INBOX_ERRORS.refused
  if (e.tlsFailed || /CERT|SELF_SIGNED|UNABLE_TO_VERIFY|UNABLE_TO_GET_ISSUER|ERR_TLS|HOSTNAME|ALTNAME/i.test(code)) return INBOX_ERRORS.certificate
  if (/TIMEDOUT|ETIMEOUT|TIMEOUT/i.test(code) || e.name === 'TimeoutError') return INBOX_ERRORS.timeout
  if (/ENOTFOUND|ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|ECONNRESET|EAI_AGAIN/i.test(code)) return INBOX_ERRORS.unreachable
  return INBOX_ERRORS.other
}

export class InboxError extends Error {
  override name = 'InboxError'
}

/** The client options: TLS on 993, no logs, no IDLE, no compression, nothing switched on by itself. */
export function clientOptions(c: { host: string; user: string; pass: string }): ImapFlowOptions {
  const test = shared.__markosInboxTls
  // rejectUnauthorized is pinned (review 6b): never Node's default, which an environment variable can flip.
  const tls: ConnectionOptions = { minVersion: 'TLSv1.2', rejectUnauthorized: true, ...(test?.ca ? { ca: test.ca } : {}) }
  return {
    host: c.host,
    port: test?.port ?? IMAP_PORT,
    secure: true,
    tls,
    auth: { user: c.user, pass: c.pass },
    logger: false,
    emitLogs: false,
    logRaw: false,
    disableAutoIdle: true,
    disableCompression: true,
    disableAutoEnable: true,
    disableBinary: true,
    qresync: false,
    connectionTimeout: READ_LIMIT_MS,
    greetingTimeout: READ_LIMIT_MS,
    socketTimeout: READ_LIMIT_MS,
    maxLiteralSize: MAX_LITERAL,
    maxResponseSize: MAX_LITERAL + 64 * 1024,
  }
}

export interface ReadResult { read: number; kept: number; uidValidity: string | null; lastUid: number | null }

type Fetched = { uid: number; source?: Buffer; internalDate?: Date | string }

/** The longest UID set one command carries (review 6b round 3); servers' line limits start near 8,000. */
export const MAX_SET_CHARS = 900

/**
 * UIDs as IMAP sequence sets: sorted, runs packed as "a:b", and split so no set passes `max`
 * characters (one UID longer than that still gets a set of its own). Pure.
 */
export function uidSets(uids: number[], max = MAX_SET_CHARS): string[] {
  const sorted = [...new Set(uids)].sort((a, b) => a - b)
  const sets: string[] = []
  let cur = ''
  for (let i = 0; i < sorted.length;) {
    let j = i
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j++
    const part = i === j ? `${sorted[i]}` : `${sorted[i]}:${sorted[j]}`
    if (cur && cur.length + 1 + part.length > max) { sets.push(cur); cur = '' }
    cur = cur ? `${cur},${part}` : part
    i = j + 1
  }
  if (cur) sets.push(cur)
  return sets
}

/**
 * One read of the inbox: the new messages since the last read (or the last 7 days), kept as
 * Support messages. `testOnly`: Test in Settings reads the last 7 days and keeps nothing.
 * Throws InboxError with code's words; the read is recorded either way (support_inbox_state).
 */
export async function readInbox(productId: string, opts: { testOnly?: boolean } = {}): Promise<ReadResult> {
  const key = readOutsideKey(productId, 'imap')
  const host = key?.config.host
  const user = key?.config.address
  if (!key?.secret || !host || !user) throw new InboxError(INBOX_ERRORS.notConnected)
  const supabase = db()
  const { data: state } = await supabase.from('support_inbox_state').select('uidvalidity, last_uid, failures, failing_since, connected_at, stuck_uid, stuck_tries').eq('product_id', productId).maybeSingle()
  const connectedAt = state?.connected_at ? Date.parse(state.connected_at as string) : null
  const client = new ImapFlow(clientOptions({ host, user, pass: key.secret }))
  // imapflow emits errors on the client too: swallow them (the awaited call rejects with its own).
  client.on('error', () => undefined)
  const limit = setTimeout(() => { try { client.close() } catch { /* already closed */ } }, READ_LIMIT_MS)
  try {
    await client.connect()
    const box = await client.mailboxOpen('INBOX', { readOnly: true })
    const uidValidity = String(box.uidValidity)
    const known = !opts.testOnly && state?.uidvalidity === uidValidity && state?.last_uid != null
    let uids: number[]
    // A first read's mail from before Connect (review 6b round 2): never in the way of new mail.
    const before = new Set<number>()
    if (known) {
      // New UIDs only. "n:*" returns the last message even when it is older than n: filtered below.
      uids = []
      for await (const m of client.fetch(`${Number(state!.last_uid) + 1}:*`, { uid: true }, { uid: true })) uids.push(m.uid)
      uids = uids.filter(u => u > Number(state!.last_uid))
    } else {
      const since = new Date(nowMs() - FIRST_READ_DAYS * 86_400_000)
      uids = ((await client.search({ since }, { uid: true })) || []) as number[]
      // SEARCH SINCE goes by the day: the split is by each message's INTERNALDATE (no body fetched).
      if (!opts.testOnly && connectedAt !== null && uids.length) {
        // In packed sets of bounded length (review 6b round 3): 2,000 UIDs joined by commas pass
        // the line length servers accept.
        for (const set of uidSets(uids)) {
          for await (const m of client.fetch(set, { uid: true, internalDate: true }, { uid: true })) {
            const t = m.internalDate ? new Date(m.internalDate).getTime() : NaN
            if (Number.isFinite(t) && t < connectedAt) before.add(m.uid)
          }
        }
      }
    }
    const all = [...new Set(uids)].sort((a, b) => a - b)
    // The oldest 50 new ones (review 6b), and on a first read up to 50 of the newest from before
    // Connect, kept set aside; older ones from before Connect are passed over (review 6b round 2).
    const fresh = all.filter(u => !before.has(u))
    const old = all.filter(u => before.has(u))
    const passed = new Set(old.slice(0, Math.max(0, old.length - MAX_BEFORE_CONNECT)))
    const batch = [...fresh.slice(0, MAX_PER_READ), ...old.slice(passed.size)].sort((a, b) => a - b)
    const fetched: Fetched[] = []
    // Test in Settings only counts: it fetches no message at all.
    if (batch.length && !opts.testOnly) {
      for (const set of uidSets(batch)) {
        for await (const m of client.fetch(set, { uid: true, internalDate: true, source: { maxLength: PEEK_BYTES } }, { uid: true })) {
          fetched.push({ uid: m.uid, source: m.source, internalDate: m.internalDate })
        }
      }
    }
    await client.logout().catch(() => undefined)
    if (opts.testOnly) {
      // A Test that signed in and read clears the trouble alarm (review 6b); the place is untouched.
      await supabase.from('support_inbox_state').update({ failures: 0, failing_since: null, last_error: null }).eq('product_id', productId)
      const lastUid = batch.length ? Math.max(...batch) : null
      return { read: batch.length, kept: 0, uidValidity, lastUid }
    }
    // The place is the highest UID with every UID up to it settled: kept, set aside, passed over,
    // or gone from the server between the search and the fetch.
    const got = new Set(fetched.map(f => f.uid))
    const settled = new Set<number>([...passed, ...batch.filter(u => !got.has(u))])
    let at = 0
    let place: number | null = known ? Number(state!.last_uid) : null
    const advance = () => {
      while (at < all.length && settled.has(all[at])) place = Math.max(place ?? 0, all[at++])
      return place
    }
    let kept = 0
    for (const f of fetched.sort((a, b) => a.uid - b.uid)) {
      const received = f.internalDate ? new Date(f.internalDate).getTime() : NaN
      const beforeConnect = connectedAt !== null && Number.isFinite(received) && received < connectedAt
      const arrivedAt = Number.isFinite(received) ? new Date(received).toISOString() : null
      try {
        // A message the server sent no text for is kept set aside with why, never passed over (review 6b round 5).
        if (!f.source) await setAsideUnkept(productId, { reason: SET_ASIDE_UNPARSED, key: `#uid:${uidValidity}:${f.uid}` }, arrivedAt)
        else if (await keepMessage(productId, f.source, { before: beforeConnect, arrivedAt })) kept++
      } catch (err) {
        // A message that can't be kept (review 6b round 2): the read stops here, as before, but
        // after MAX_KEEP_TRIES reads it is set aside with why and the place moves past it, so no
        // single message can stop the reader.
        const tries = (state?.uidvalidity === uidValidity && Number(state?.stuck_uid) === f.uid ? Number(state?.stuck_tries ?? 0) : 0) + 1
        if (tries < MAX_KEEP_TRIES) {
          await supabase.from('support_inbox_state').upsert({ product_id: productId, uidvalidity: uidValidity, stuck_uid: f.uid, stuck_tries: tries })
          throw err
        }
        await setAsideUnkept(productId, err, arrivedAt)
      }
      settled.add(f.uid)
      // The place, after each message (review 6b): a restart never reads it again.
      const { error: placeError } = await supabase.from('support_inbox_state').upsert({ product_id: productId, uidvalidity: uidValidity, last_uid: advance(), stuck_uid: null, stuck_tries: 0 })
      if (placeError) throw new InboxError(INBOX_ERRORS.other)
    }
    const lastUid = advance()
    await supabase.from('support_inbox_state').upsert({ product_id: productId, uidvalidity: uidValidity, last_uid: lastUid, last_ok_at: nowIso(), failing_since: null, failures: 0, last_error: null })
    return { read: fetched.length, kept, uidValidity, lastUid }
  } catch (err) {
    const text = err instanceof InboxError ? err.message : inboxErrorText(err)
    try { client.close() } catch { /* already closed */ }
    // The failure columns only (review 6b): the place saved message by message is never rolled back.
    await supabase.from('support_inbox_state').upsert({
      product_id: productId, failures: (state?.failures ?? 0) + 1, failing_since: state?.failing_since ?? nowIso(), last_error: text,
    })
    throw new InboxError(text)
  } finally {
    clearTimeout(limit)
  }
}

/** A message the database refused, with what is safe to keep of it: its sender's address, subject and key, made plain. */
class UnkeptMessage extends Error {
  override name = 'UnkeptMessage'
  constructor(readonly from: string, readonly subject: string, readonly key: string | null) { super('Could not keep the message') }
}

/** What a set-aside record of a message keeps: why, and what is safe of it (never its text). */
interface Unkept { reason: string; from?: string; subject?: string; key?: string | null }

/**
 * The visible record of a message MarkOS couldn't keep as usual (review 6b rounds 2 and 5): set
 * aside with code's reason (after 3 reads the database refused; no sender address; unparseable;
 * no text from the server), no text, and only its sender, plain subject and a key: a hash of its
 * source (never a header id), so reading it again (a new UIDVALIDITY) never makes a second record. If even that is refused, the bare record; and if that is refused too, the place
 * still moves on (the reader never stops for one message).
 */
async function setAsideUnkept(productId: string, why: unknown, arrivedAt: string | null): Promise<void> {
  const at = nowIso()
  const u: Unkept = why instanceof UnkeptMessage ? { reason: SET_ASIDE_UNKEPT, from: why.from, subject: why.subject, key: why.key }
    : why && typeof why === 'object' && 'reason' in why ? (why as Unkept) : { reason: SET_ASIDE_UNKEPT }
  const row = {
    product_id: productId, source: 'imap', from_address: '', subject: '', received_at: arrivedAt ?? at,
    state: 'set_aside', state_reason: u.reason, tainted: true, created_at: at, updated_at: at,
  }
  const safe = { ...(u.from ? { from_address: u.from } : {}), ...(u.subject ? { subject: u.subject } : {}), ...(u.key ? { message_id: u.key } : {}) }
  const { error } = await db().from('support_messages').insert({ ...row, ...safe })
  // Already kept by an earlier read (the same key): nothing more to do.
  if (error?.code === '23505') return
  if (error && Object.keys(safe).length) await db().from('support_messages').insert(row)
}

/** A key for a message that can't be read: a hash of its source. */
const sourceKey = (source: Buffer) => `#source-sha256:${createHash('sha256').update(source).digest('hex')}`

/** One fetched message, parsed (postal-mime, pure JS) and kept. Attachments are never opened: only their names. */
async function keepMessage(productId: string, source: Buffer, opts: { before: boolean; arrivedAt: string | null }): Promise<boolean> {
  const { default: PostalMime } = await import('postal-mime')
  let mail: Awaited<ReturnType<typeof PostalMime.parse>>
  try {
    mail = await PostalMime.parse(source, { attachmentEncoding: 'arraybuffer', maxNestingDepth: 20 })
  } catch {
    // Unparseable: kept set aside with why, never dropped (review 6b round 5).
    await setAsideUnkept(productId, { reason: SET_ASIDE_UNPARSED, key: sourceKey(source) }, opts.arrivedAt)
    return false
  }
  const headers: Record<string, string> = {}
  for (const h of mail.headers ?? []) if (!(h.key in headers)) headers[h.key.toLowerCase()] = h.value
  const received = mail.date && !Number.isNaN(Date.parse(mail.date)) ? new Date(Math.min(Date.parse(mail.date), nowMs())).toISOString() : nowIso()
  try {
    const r = await receiveMessage({
      productId, source: 'imap', from: mail.from?.address ?? '', subject: mail.subject ?? '', receivedAt: received,
      text: mail.text ?? null, html: mail.html ?? null, messageId: mail.messageId ?? null, references: mail.references ?? null,
      inReplyTo: mail.inReplyTo ?? null, headers, attachments: (mail.attachments ?? []).map(a => a.filename ?? 'unnamed'),
      beforeConnect: opts.before, arrivedAt: opts.arrivedAt,
    })
    // No sender address MarkOS can read (a group, a name only): kept set aside with why, never dropped (review 6b round 5).
    if (r.state === 'empty') {
      await setAsideUnkept(productId, { reason: SET_ASIDE_NO_SENDER, subject: subjectText(mail.subject ?? ''), key: sourceKey(source) }, opts.arrivedAt)
      return false
    }
    return r.id !== null
  } catch {
    // Only what is safe to keep travels on: never the database's or the server's words.
    throw new UnkeptMessage(addressOf(mail.from?.address ?? '') ?? '', subjectText(mail.subject ?? ''), sourceKey(source))
  }
}
