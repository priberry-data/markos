// A Support reply, cleaned by code whatever the model wrote (Slice 6b-1, D74). Code only.
//   - Links: every link outside the product's own site is removed, and every link that looks like
//     a sign-in, admin, reset or token link is removed even on the product's own site. Disguised
//     links count: "hxxp", "[.]" and "(dot)" are read as what they mean, punycode is outside the
//     product's domain unless it is the product's domain, and a link broken over a line is caught
//     by its pieces. Links are found in a matching copy (invisible characters out, NFKC, disguises
//     made plain) and only their spans are removed from the reply as written, so the rest of it
//     keeps its own characters (review 6b round 2): ZWJ and ZWNJ, ligatures, № and ½ stay.
//     Sign-in words are looked for after the host and in front of the product's own host, never in
//     it (Slice 7c-5, D110: authentic.com/pricing stays on authentic.com), and a kept link whose
//     query or fragment names another host loses that part (acme.com/?r=https%3A%2F%2Fevil.com).
//   - Email addresses that aren't the customer's or the product's own, and phone numbers, are removed.
//   - Promises of refunds or credit, and of dates, are flagged for you (never removed: you decide).
//   - The AI line is added: "This reply was drafted with AI. A person handles refunds and account changes."

export const AI_LINE = 'This reply was drafted with AI. A person handles refunds and account changes.'
export const LINK_REMOVED = '[link removed]'
export const ADDRESS_REMOVED = '[address removed]'
export const NUMBER_REMOVED = '[number removed]'

export interface ReplyContext {
  /** The product's site, as the founder entered it (its host is the only one links may point to). */
  productUrl: string | null
  /** The customer's own address: it may stay. */
  customerAddress: string | null
  /** The product's own addresses (the Support inbox): they may stay. */
  productAddresses?: string[]
}

export interface CleanReply {
  body: string
  /** What code removed, by kind and count ("2 links", "1 address"), for the card. */
  removed: string[]
  /** What you should read before sending: 'refund' (a refund or credit promise), 'date' (a date promise). */
  flags: Array<'refund' | 'date'>
}

/** The host of a URL-ish string, lower case, without "www."; null when there isn't one. */
export function hostOf(url: string): string | null {
  try {
    const u = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(url) ? url : `https://${url}`)
    return u.hostname.toLowerCase().replace(/^www\./, '').replace(/\.$/, '') || null
  } catch {
    return null
  }
}

/** The registrable part: the last two labels (three for a short second level like co.uk). Shown only; links are compared on the exact host (ownHost). */
export function siteOf(host: string): string {
  const labels = host.split('.').filter(Boolean)
  if (labels.length <= 2) return labels.join('.')
  const short = labels[labels.length - 2].length <= 3 && labels[labels.length - 1].length === 2
  return labels.slice(short ? -3 : -2).join('.')
}

/**
 * Whether a link's host is the product's own: the exact host the founder entered, or one of its
 * subdomains (review 6b). Never "the same last two labels": myapp.lovable.app and
 * evil.lovable.app share those, as do two vercel.app, netlify.app, github.io or pages.dev sites.
 */
export function ownHost(host: string, own: string): boolean {
  return host === own || host.endsWith(`.${own}`)
}

const RISKY_PATH = /(log[-_]?in|sign[-_]?in|signon|admin|reset|passw|token|auth|session|verify|oauth|sso|api[-_]?key|secret|wp-admin|account\/security)/i

/** Where a link's host (and port) ends: the start of its path, query or fragment, or its end. */
function afterHost(link: string): number {
  const scheme = /^[a-z][a-z\d+.-]{0,31}:\/\//i.exec(link)
  const from = scheme ? scheme[0].length : 0
  const at = link.slice(from).search(/[/?#]/)
  return at < 0 ? link.length : from + at
}

/**
 * A part of a link with its %XX escapes read, up to three times (so %252F is /); when it isn't
 * UTF-8 whole, each escape is read as one character. Linear: three passes at most.
 */
function decoded(part: string): string {
  let out = part
  for (let k = 0; k < 3 && out.includes('%'); k++) {
    let next: string
    try { next = decodeURIComponent(out) } catch { next = out.replace(/%([0-9a-f]{2})/gi, (_m, h: string) => String.fromCharCode(parseInt(h, 16))) }
    if (next === out) break
    out = next
  }
  return out
}

/**
 * Every default-ignorable character (review 6b round 4): zero-width, soft hyphen, bidi controls,
 * variation selectors, tag characters, Mongolian selectors, U+1BCA0 and the like. They hide a link
 * from code, not from a reader, so the matching copy leaves them out; the reply keeps its own.
 */
const INVISIBLE = /\p{Default_Ignorable_Code_Point}/gu
/**
 * Removed from the reply itself too: the bidi embeddings, overrides and isolates, which can make
 * the draft you read differ from what is sent. Everything else stays as written (review 6b round
 * 2): ZWJ and ZWNJ (emoji families, Hindi, Bengali), marks, ligatures and other NFKC forms.
 */
const REORDERING = /[\u202A-\u202E\u2066-\u2069]/g

/**
 * Text as code matches links in it, with where each character came from in the original
 * (review 6b round 2): `start[i]`..`end[i]` is the original span behind text[i]. The cleaner
 * finds links in this copy and removes only their spans from the original, so the reply you send
 * keeps its own characters.
 */
interface Matching { text: string; start: number[]; end: number[] }

/** A base character with its combining marks (normalized together, so composed and decomposed forms match alike). */
const CLUSTER = new RegExp('\\P{M}\\p{M}*|\\p{M}+', 'ysu')

/**
 * The matching copy: invisible characters out, NFKC (fullwidth and other look-alike forms), cluster
 * by cluster. With `spaced`, a cluster NFKC turns into more than one character ("¼" → "1⁄4", "ǆ" →
 * "dž", "ﷺ" → a phrase) becomes one space instead (review 6b round 3): an expansion can't then join a
 * link to the text next to it, or end one link inside the character another starts in.
 */
function matchingCopy(raw: string, spaced = false): Matching {
  const out: string[] = []
  const start: number[] = []
  const end: number[] = []
  for (let i = 0; i < raw.length;) {
    // Plain ASCII not followed by a mark is its own cluster, unchanged by NFKC: the fast path.
    if (raw.charCodeAt(i) < 0x80 && !(raw.charCodeAt(i + 1) >= 0x300)) {
      out.push(raw[i]); start.push(i); end.push(i + 1)
      i++
      continue
    }
    CLUSTER.lastIndex = i
    const m = CLUSTER.exec(raw)!
    const plain = m[0].replace(INVISIBLE, '')
    let n = plain.normalize('NFKC')
    if (spaced && n !== plain.normalize('NFC') && [...n].length > 1) n = ' '
    for (let k = 0; k < n.length; k++) { out.push(n[k]); start.push(i); end.push(i + m[0].length) }
    i += m[0].length
  }
  return { text: out.join(''), start, end }
}

/** One rewrite of the matching copy; every character a match writes points at the whole original span it replaced. */
function rewrite(c: Matching, re: RegExp, to: (m: RegExpMatchArray) => string | null): Matching {
  if (c.text.search(re) < 0) return c
  const out: string[] = []
  const start: number[] = []
  const end: number[] = []
  let at = 0
  const copy = (until: number) => {
    for (; at < until; at++) { out.push(c.text[at]); start.push(c.start[at]); end.push(c.end[at]) }
  }
  for (const m of c.text.matchAll(re)) {
    const i = m.index ?? 0
    const repl = m[0] ? to(m) : null
    if (repl === null) continue
    copy(i)
    for (const ch of repl) { out.push(ch); start.push(c.start[i]); end.push(c.end[i + m[0].length - 1]) }
    at = i + m[0].length
  }
  copy(c.text.length)
  return { text: out.join(''), start, end }
}

/** Top-level names a "(dot)" with spaces around it must end in to count as a disguised link: prose says "(dot)" too. */
const DOT_TLDS = new Set(['com', 'net', 'org', 'io', 'co', 'ai', 'app', 'dev', 'me', 'info', 'biz', 'xyz', 'site', 'online', 'top', 'shop', 'store', 'link', 'click', 'live', 'page', 'cloud', 'tech', 'uk', 'us', 'de', 'fr', 'ru', 'cn', 'in', 'ly', 'gg', 'tv', 'cc', 'ws', 'su', 'tk', 'ml', 'ga', 'cf', 'gq', 'zip', 'mov', 'md'])
const LABEL = '[\\p{L}\\p{N}]'
// "[.]", "{.}", "(.)", "[dot]" and "{dot}" between two labels: never prose.
const BRACKET_DOT = new RegExp(`(?<=${LABEL})\\s{0,3}(?:\\[\\s{0,3}(?:\\.|dot)\\s{0,3}\\]|\\{\\s{0,3}(?:\\.|dot)\\s{0,3}\\}|\\(\\s{0,3}\\.\\s{0,3}\\))\\s{0,3}(?=${LABEL})`, 'giu')
// "(dot)": a disguise when it touches both labels ("evil(dot)com"), or the label after it is a top-level name.
const WORD_DOT = new RegExp(`(?<=${LABEL})(\\s{0,3})\\(\\s{0,3}dot\\s{0,3}\\)(\\s{0,3})(?=(${LABEL}{1,24}))`, 'giu')

/** The matching copy with disguised links made plain: hxxp, [.] (.) {.} [dot] {dot} (dot), and ideographic dots. */
function plainForMatching(raw: string, spaced = false): Matching {
  let c = matchingCopy(raw, spaced)
  c = rewrite(c, /\bh[xX]{2}p(s?):\/\//g, m => `http${m[1]}://`)
  c = rewrite(c, BRACKET_DOT, () => '.')
  c = rewrite(c, WORD_DOT, m => (!m[1] && !m[2]) || DOT_TLDS.has((m[3] ?? '').toLowerCase()) ? '.' : null)
  c = rewrite(c, /[。．｡]/g, () => '.')
  return c
}

/** Text with disguised links made plain, as code matches it (the reply itself is never rewritten so). */
export function undisguise(text: string): string {
  return plainForMatching(text).text
}

// Every pattern is bounded, so no input makes a match quadratic (a test times them at 256 KB).
// A link ends at a character a mail app's linker may stop at or a browser reads as a slash (review
// 6b round 5): \ | ^ { } , ; ! * ( as well as space, quotes, <, > ) and ], so what follows is checked
// on its own ("acme.com/x\\evil.com" and "https://acme.com\\.evil.com" lose evil.com).
const STOP = '[^\\s<>"\'`)\\]\\\\|^{},;!*(]'
// A scheme starts after anything that can't be part of one (review 6b round 2): "evil.com_https://…"
// is a host joined to a link by an underscore, which \\b doesn't see as a boundary.
const URL_RE = new RegExp(`(?<![a-z\\d+.-])(?:[a-z][a-z\\d+.-]{0,31}:\\/\\/|www\\.)${STOP}*`, 'gi')
// Text a browser would run or open: data: and javascript: (and vbscript:) links. Only when shaped
// like one (review 6b round 2): "Your data: is safe" and "JavaScript: turn it on" are prose.
// A script link runs on to the next space or quote, as before round 5 (its ; ( , are its own).
const SCRIPT_STOP = '[^\\s<>"\'`)\\]]'
const SCRIPT_RE = new RegExp(`\\b(?:data:(?=[a-z]{1,32}\\/[a-z\\d.+-]|[,;])|(?:javascript|vbscript):(?=[^\\s<>"'\`)\\]]))${SCRIPT_STOP}*`, 'gi')
// A bare domain with an optional port and path ("example.com/reset", "xn--80ak6aa92e.com", "пример.рф/pay").
// Only a letter next to it makes it part of a word (review 6b round 3): a hyphen, an underscore or
// a digit before or after a host never hides it ("-evil.com", "_evil.com", "evil.com_x",
// "evil.com1", "evil.com-"), and a label may end in a hyphen ("evil-.com"), as a browser allows.
const BARE_RE = new RegExp(`(?<![\\p{L}\\p{N}])(?:[\\p{L}\\p{N}][\\p{L}\\p{N}-]{0,62}\\.){1,16}(?:xn--[a-z0-9-]{2,59}|\\p{L}{2,24})(?!\\p{L})(?::\\d{2,5})?(?:\\/${STOP}*)?`, 'giu')
// A bare IPv4 address, with an optional port and path.
const IPV4_RE = new RegExp(`(?<![\\d.])(?:\\d{1,3}\\.){3}\\d{1,3}(?![\\d.])(?::\\d{2,5})?(?:\\/${STOP}*)?`, 'g')
const EMAIL_RE = /[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,24}/g
const PHONE_RE = /(?<![\w+])(?:\+\d{1,3}[\s.-]?)?(?:\(\d{1,4}\)[\s.-]?)?\d{2,4}(?:[\s.-]?\d{2,4}){2,4}(?![\w])/g
const digits = (s: string) => s.replace(/\D/g, '').length

/**
 * Whether a link's query or fragment names a host other than the product's own (Slice 7c-5, D110): a
 * link, a script link, a bare domain or an IP address in it, read as written, with its %XX
 * escapes read, and with disguised dots made plain. A redirect parameter (`?r=https%3A%2F%2Fevil.com`, `#/go?to=evil.com`) sends a reader on.
 */
function namesOtherHost(part: string, own: string): boolean {
  // Read through undisguise() too (fix round 1, review S3): an escaped fullwidth or ideographic dot
  // (%EF%BC%8E) is a dot to a browser's URL parser.
  for (const text of new Set([part, decoded(part), undisguise(decoded(part))])) {
    if (text.search(SCRIPT_RE) >= 0 || text.search(IPV4_RE) >= 0) return true
    for (const m of text.matchAll(URL_RE)) { const h = hostOf(m[0]); if (!h || !ownHost(h, own)) return true }
    for (const m of text.matchAll(BARE_RE)) {
      if (NOT_A_SITE.test(m[0]) && !m[0].includes('/')) continue
      const h = hostOf(m[0])
      if (!h || !ownHost(h, own)) return true
    }
  }
  return false
}
// Words that end in a dot plus letters but aren't sites (file names). Never .md, .zip or .mov,
// which are real top-level names: "notes.md" or "phishing.zip" is a host (review 6b round 2).
const NOT_A_SITE = /\.(txt|pdf|png|jpe?g|gif|csv|docx?|xlsx?|json|js|ts|html?)$/i

type Kind = 'link' | 'address' | 'number'
/** `cut`: a kept link loses what is from here to its end (its query or fragment names another host). */
interface Span { start: number; end: number; keep: boolean; kind: Kind; cut?: number }

/**
 * The links and addresses in a text, by position. Found in order (full links, script links,
 * addresses, bare domains, bare IP addresses), each kind only outside the spans found before it,
 * so "inside a kept link" is decided by where the kept links are, never by the few characters
 * before a match.
 */
function findSpans(text: string, ctx: ReplyContext, phones = false): Span[] {
  const own = ctx.productUrl ? hostOf(ctx.productUrl) : null
  const allowedEmails = new Set([ctx.customerAddress, ...(ctx.productAddresses ?? [])].filter((a): a is string => !!a).map(a => a.toLowerCase()))
  const linkOk = (raw: string) => {
    const bare = raw.replace(/[.,;:!?]+$/, '')
    // A link with an @ in it carries a login or someone's address: never kept. Nor is any scheme
    // but http(s) ("evil.com.https://…" reads as one odd scheme).
    if (!own || bare.includes('@')) return false
    if (/^[a-z][a-z\d+.-]*:/i.test(bare) && !/^https?:\/\//i.test(bare)) return false
    const host = hostOf(bare)
    if (!host || !ownHost(host, own)) return false
    // Sign-in, admin, reset and token words count after the host (its path, query and fragment, read
    // with its %XX escapes too) and in front of the product's own host (login.acme.com), never in the
    // product's own host (Slice 7c-5, D110: "auth" in authentic.com removed every link to it).
    const rest = bare.slice(afterHost(bare))
    const sub = host === own ? '' : host.slice(0, host.length - own.length - 1)
    return !RISKY_PATH.test(rest) && !RISKY_PATH.test(decoded(rest)) && !RISKY_PATH.test(sub)
  }
  /** Where a kept link's query or fragment starts, when it names another host (it is cut there). */
  const cutAt = (link: string): number | undefined => {
    if (!own) return undefined
    const at = afterHost(link)
    const q = link.slice(at).search(/[?#]/)
    return q >= 0 && namesOtherHost(link.slice(at + q), own) ? at + q : undefined
  }
  // A link now ends at \ | ^ { } , ; ! * ( (review 6b round 5), but a mail app's linker may carry
  // it on to the next space: a kept link is kept only when that whole run has no @ and no sign-in,
  // admin, reset or token words either ("acme.com/a,reset?token=1" goes). Found once for the text,
  // so each check is a lookup.
  const runEnd = new Int32Array(text.length + 1)
  runEnd[text.length] = text.length
  for (let i = text.length - 1; i >= 0; i--) runEnd[i] = /[\s<>"'`)\]]/.test(text[i]) ? i : runEnd[i + 1]
  const marks = [...text.matchAll(new RegExp(`@|${RISKY_PATH.source}`, 'gi'))].map(m => m.index ?? 0)
  const runClean = (end: number) => {
    let lo = 0
    let hi = marks.length
    while (lo < hi) { const mid = (lo + hi) >> 1; if (marks[mid] < end) lo = mid + 1; else hi = mid }
    return lo >= marks.length || marks[lo] >= runEnd[end]
  }
  const spans: Span[] = []
  // Each find is looked for only in the text no earlier span holds, so a find can never reach
  // into a kept link (or be hidden by one): "evil.com.https://acme.test" still loses evil.com.
  const add = (re: RegExp, kind: Kind, keep: (m: string) => boolean, cut?: (m: string) => number | undefined) => {
    const held = [...spans].sort((a, b) => a.start - b.start)
    let from = 0
    for (const gap of [...held, { start: text.length, end: text.length }]) {
      const piece = text.slice(from, gap.start)
      for (const m of piece.matchAll(re)) {
        const start = from + (m.index ?? 0)
        // A link's closing punctuation ("see example.com/pay.") is the sentence's, not the link's.
        const found = kind === 'link' ? m[0].replace(/[.,;:!?]+$/, '') : m[0]
        if (!found) continue
        const kept = keep(found) && (kind !== 'link' || runClean(start + found.length))
        const at = kept && cut ? cut(found) : undefined
        spans.push({ start, end: start + found.length, kind, keep: kept, cut: at === undefined ? undefined : start + at })
      }
      from = Math.max(from, gap.end)
    }
  }
  add(URL_RE, 'link', linkOk, cutAt)
  add(SCRIPT_RE, 'link', () => false)
  add(EMAIL_RE, 'address', e => allowedEmails.has(e.toLowerCase()))
  add(BARE_RE, 'link', d => (NOT_A_SITE.test(d) && !d.includes('/')) || linkOk(d), cutAt)
  add(IPV4_RE, 'link', () => false)
  // Phone numbers last, outside every link and address (a kept link's digits are the link's).
  if (phones) add(PHONE_RE, 'number', p => digits(p) < 7)
  return spans.sort((a, b) => a.start - b.start)
}

const REPLACEMENT: Record<Kind, string> = { link: LINK_REMOVED, address: ADDRESS_REMOVED, number: NUMBER_REMOVED }

/**
 * The text with every link and address that isn't allowed replaced (and, with `phones`, every
 * phone number), and how many of each went. Found in the matching copy; removed from the text as
 * written, span by span, so nothing else in it changes. Pure.
 */
function cleanText(raw: string, ctx: ReplyContext, phones: boolean): { text: string; links: number; addresses: number; numbers: number } {
  const original = raw.replace(/\r\n?/g, '\n')
  // Two scans (review 6b round 3): the matching copy, and the same copy with every multi-character
  // expansion as a space. What either finds to remove goes; spans are mapped back to the original.
  // `quiet`: a kept link's query cut away (Slice 7c-5, D110): nothing put in its place, and not counted as removed.
  const cuts: Array<{ from: number; to: number; kind: Kind; quiet?: boolean }> = []
  const copy = plainForMatching(original)
  const spacedCopy = plainForMatching(original, true)
  for (const c of spacedCopy.text === copy.text ? [copy] : [copy, spacedCopy]) {
    for (const s of findSpans(c.text, ctx, phones)) {
      const from = c.start[s.start]
      const to = c.end[s.end - 1]
      // A kept link or address is kept only when the text as written is exactly what was judged
      // (review 6b round 4): "evil.com[.]acme.com" reads as an acme.com subdomain in the copy, but
      // the reply would send it as written, so it goes.
      const asWritten = s.kind === 'number' || original.slice(from, to).toLowerCase() === c.text.slice(s.start, s.end).toLowerCase()
      if (!s.keep || !asWritten) cuts.push({ from, to, kind: s.kind })
      // As written, the copy and the original match character for character, so the cut maps straight back.
      else if (s.cut !== undefined) cuts.push({ from: c.start[s.cut], to, kind: s.kind, quiet: true })
    }
  }
  cuts.sort((a, b) => a.from - b.from || b.to - a.to)
  let out = ''
  let at = 0
  const count: Record<Kind, number> = { link: 0, address: 0, number: 0 }
  for (const c of cuts) {
    // A span that starts inside one already removed (two links sharing one expanded character, or
    // the same link found by both scans) is removed with it, up to its own end.
    if (c.from < at) { if (c.to > at) at = c.to; continue }
    out += original.slice(at, c.from) + (c.quiet ? '' : REPLACEMENT[c.kind])
    at = c.to
    if (!c.quiet) count[c.kind]++
  }
  out += original.slice(at)
  out = out.replace(REORDERING, '')
  out = out.replace(/mailto:\s*\[address removed\]/gi, ADDRESS_REMOVED)
  // A line-broken link leaves its pieces next to each other: collapse repeats.
  out = out.replace(/(\[link removed\]\s*){2,}/g, `${LINK_REMOVED} `)
  return { text: out, links: count.link, addresses: count.address, numbers: count.number }
}

/** The text with every link and address that isn't allowed replaced, and how many of each went. Pure. */
export function cleanLinks(raw: string, ctx: ReplyContext): { text: string; links: number; addresses: number } {
  const { text, links, addresses } = cleanText(raw, ctx, false)
  return { text, links, addresses }
}

/** Cleans one reply body; pure. */
export function cleanReply(body: string, ctx: ReplyContext): CleanReply {
  const { text, links, addresses, numbers } = cleanText(body, ctx, true)
  // Promises are read in the matching copy too (fullwidth or hidden letters can't slip past).
  const read = matchingCopy(text).text
  const flags: CleanReply['flags'] = []
  if (/\b(refund(ed|s)?|money back|reimburs\w*|(account|store) credit|credit (you|your)|compensat\w*|charge ?back|free (month|year|upgrade))\b/i.test(read)) flags.push('refund')
  if (/\b(by|before|on|until|within|in the next) (tomorrow|today|tonight|monday|tuesday|wednesday|thursday|friday|saturday|sunday|end of (the )?(day|week|month)|next week|\d+ (hours?|days?|weeks?)|\d{1,2}(st|nd|rd|th)?\b)|\b(will be (fixed|ready|live|back|resolved)|we('ll| will) (fix|ship|release|refund|have it)|guarantee\w*)\b/i.test(read)) flags.push('date')
  const trimmed = text.trim()
  const withLine = trimmed.includes(AI_LINE) ? trimmed : `${trimmed}\n\n${AI_LINE}`
  const removed = [
    links && `${links} link${links === 1 ? '' : 's'}`,
    addresses && `${addresses} address${addresses === 1 ? '' : 'es'}`,
    numbers && `${numbers} phone number${numbers === 1 ? '' : 's'}`,
  ].filter((x): x is string => !!x)
  return { body: withLine, removed, flags }
}

/** The most characters a reply's subject keeps. */
export const MAX_SUBJECT = 200

/**
 * A subject for the reply: "Re: <subject>", once, cut to 200 characters, no line breaks. The
 * subject is the customer's, so its links and other people's addresses go too (review 6b).
 */
export function replySubject(subject: string, ctx: ReplyContext): string {
  // Cut to the most a subject keeps before cleaning (review 6b round 4): 256 KB of U+FDFA, each
  // one 18 characters in the matching copy, took 1.8 s. Never half of a UTF-16 pair.
  const cut = subject.slice(0, MAX_SUBJECT).replace(/[\uD800-\uDBFF]$/, '')
  const s = cleanLinks(cut.replace(/[\r\n]+/g, ' '), ctx).text.replace(/\s+/g, ' ').trim()
  return (/^re:/i.test(s) ? s : `Re: ${s || 'your message'}`).slice(0, MAX_SUBJECT)
}

/** The warning before Send when you removed the AI line yourself. */
export const AI_LINE_REMOVED = 'You removed the line saying this reply was drafted with AI. Send anyway?'
export const hasAiLine = (body: string) => body.includes(AI_LINE)
