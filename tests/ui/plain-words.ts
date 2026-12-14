// The words founder-facing screens never use (design §9 "Words you meet"). Shared by the
// glossary test, which reads the source, and tests that read rendered pages.

export const BANNED: Array<{ re: RegExp; unless?: RegExp }> = [
  { re: /\bspec\b/i },
  { re: /\bPR\b/, unless: /pull request/i },
  { re: /\bruntime\b/i },
  { re: /\bsandbox\b/i },
  { re: /\benvelope\b/i },
  { re: /\bevals?\b/i },
  { re: /\btaint(ed)?\b/i },
  { re: /\bDRI\b/ },
  { re: /\bL[0-4]\b/ },
  // Slice 7b-2: the AI Engineer's plumbing. "the change", never "diff".
  { re: /\bworktree\b/i },
  { re: /\bbwrap\b/i },
  { re: /\brefspec\b/i },
  { re: /\bdiff\b/i },
  // Slice 7c-1: "calendar file", never the format's name. A file's own name (markos.ics) is a path.
  { re: /(^|[^.\w])ics\b/i },
  // Fix round 1 (review F13): "what the team remembers", never "memory". A key or kind in code
  // ('memory', 'memory:…') and the quote marks around the lines in a seat's prompt are plumbing,
  // never shown; a computer's memory (faults.ts: "enough memory for this model") is another word.
  { re: /\bmemory\b/i, unless: /^memory(:.*)?$|<<<MEMORY|enough memory/ },
]

/** Slice 7b-2: "token" is said only in Settings' help lines (where you make one), never elsewhere. */
export const TOKEN_WORD = /\btokens?\b/i

/** The banned patterns a piece of text uses. */
export function problems(text: string): string[] {
  return BANNED.filter(b => b.re.test(text) && !(b.unless && b.unless.test(text))).map(b => b.re.source)
}

/** The text pieces of rendered HTML (between tags), entities decoded enough to read. */
export function textOf(html: string): string[] {
  return html.replace(/<[^>]+>/g, '\n').replace(/&amp;/g, '&').replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"')
    .split('\n').map(t => t.trim()).filter(Boolean)
}
