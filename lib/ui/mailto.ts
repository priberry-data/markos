// Send from my mail app (Slice 6b-1, D74): a mailto: link your click opens, so the reply leaves
// from your own mail app, from your own address. MarkOS never sends a reply itself. Pure.
//
// The link carries To, the subject ("Re: <subject>") and the body, percent-encoded with line
// breaks as %0D%0A (RFC 6068). Some mail apps cut long links, so a body that would make the link
// longer than MAILTO_MAX characters stays out of it: the link carries To and the subject only, and
// the card copies the body for you to paste ("Copied the reply: paste it into the email").

/** The longest mailto: link MarkOS hands a mail app (some cut links near 2,000 characters). */
export const MAILTO_MAX = 1800

/** Said when the body was too long for the link and was copied instead. */
export const PASTE_BODY = 'The reply is long, so it was copied: paste it into the email your mail app opened.'

/** RFC 6068 encoding: every reserved character percent-encoded, line breaks as %0D%0A. */
export function mailtoEncode(text: string): string {
  return encodeURIComponent(text.replace(/\r\n?|\n/g, '\r\n'))
    .replace(/[!'()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
}

/** A plain address only: anything that could add a header or a second recipient is refused. */
export function mailtoAddress(to: string): string | null {
  const a = to.trim()
  return /^[^\s@<>()[\],;:"\\?&=%#]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(a) ? a : null
}

/**
 * The link for one reply, and whether the body has to be pasted (it didn't fit). Null when the
 * address isn't a plain address.
 */
export function mailtoFor(input: { to: string; subject: string; body: string }): { href: string; pasteBody: boolean } | null {
  const to = mailtoAddress(input.to)
  if (!to) return null
  const subject = input.subject.replace(/[\r\n]+/g, ' ').trim()
  const base = `mailto:${encodeURIComponent(to).replace(/%40/g, '@')}?subject=${mailtoEncode(subject)}`
  const full = `${base}&body=${mailtoEncode(input.body)}`
  return full.length <= MAILTO_MAX ? { href: full, pasteBody: false } : { href: base, pasteBody: true }
}
