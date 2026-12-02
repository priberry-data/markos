// The tainted mark. Anything that came from outside the company (a pasted
// customer conversation, text the founder pasted into the Ask bar, work made
// from a run that read the founder's notes folder) is marked
// where it lands: tasks, issues, asks, gaps and decisions. Code, not a prompt,
// keeps marked text out of the lists that feed AI calls able to read the
// founder's files or search the web. The founder still sees everything on
// their own pages.

export const FROM_CUSTOMER = '[from a customer: see Customers]'
export const PASTED = '[text you pasted: open the ask to read it]'
/** Work made from a run that read your notes folder (review 6b round 2): outside text, never "text you pasted". */
export const FROM_NOTES_FOLDER = '[informed by your notes folder: open the task to read it]'

export type TaintKind = 'customer' | 'pasted' | 'notes'

const STRENGTH: Record<TaintKind, number> = { customer: 3, pasted: 2, notes: 1 }
/**
 * The stronger of two marks (review 6b round 3): a customer's words beat text you pasted, which
 * beats your notes folder, so work made from a customer's words is never relabelled as notes.
 */
export function strongerTaint(a: TaintKind | null | undefined, b: TaintKind | null | undefined): TaintKind | null {
  if (!a) return b ?? null
  if (!b) return a
  return (STRENGTH[a] ?? 3) >= (STRENGTH[b] ?? 3) ? a : b
}

/**
 * The text to show an agent: the row's own words, or a placeholder if marked. `kind` is the
 * row's taint_kind; null or missing reads as a customer's words (old rows and old callers).
 */
export function shown(text: string, tainted: boolean | null | undefined, kind?: TaintKind | string | null): string {
  if (!tainted) return text
  return kind === 'pasted' ? PASTED : kind === 'notes' ? FROM_NOTES_FOLDER : FROM_CUSTOMER
}
