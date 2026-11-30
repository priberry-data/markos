// The tainted mark. Anything that came from outside the company (a pasted
// customer conversation, text the founder pasted into the Ask bar) is marked
// where it lands: tasks, issues, asks, gaps and decisions. Code, not a prompt,
// keeps marked text out of the lists that feed AI calls able to read the
// founder's files or search the web. The founder still sees everything on
// their own pages.

export const FROM_CUSTOMER = '[from a customer: see Customers]'
export const PASTED = '[text you pasted: open the ask to read it]'

export type TaintKind = 'customer' | 'pasted'

/**
 * The text to show an agent: the row's own words, or a placeholder if marked. `kind` is the
 * row's taint_kind; null or missing reads as a customer's words (old rows and old callers).
 */
export function shown(text: string, tainted: boolean | null | undefined, kind?: TaintKind | string | null): string {
  if (!tainted) return text
  return kind === 'pasted' ? PASTED : FROM_CUSTOMER
}
