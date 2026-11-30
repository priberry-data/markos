// Which parts of the Ask bar's text were pasted or dropped in (Slice 3a-5). Pure, so the test
// needs no browser. A range comes from the textarea's own caret before and after the paste,
// never from the clipboard's length: on Windows the clipboard holds \r\n where the textarea
// holds \n. Later edits move ranges; an edit inside one grows or shrinks it, and never removes
// the mark. The server rebases ranges after trimming (lib/company/router.ts cleanAsk).

export interface Range { start: number; end: number }
/** One change to the text: `removed` characters at `start` replaced by `inserted` characters. */
export interface Edit { start: number; removed: number; inserted: number }

/** The range a paste or drop just filled: from where the selection began to where the caret is now. */
export function rangeFromSelection(before: { start: number; end: number }, caretAfter: number): Range {
  const start = Math.min(before.start, before.end)
  return { start, end: Math.max(start, caretAfter) }
}

/** The edit a paste or drop made: the selection it replaced, and what it put there. */
export function pasteEdit(before: { start: number; end: number }, caretAfter: number): Edit {
  const r = rangeFromSelection(before, caretAfter)
  return { start: r.start, removed: Math.abs(before.end - before.start), inserted: r.end - r.start }
}

/**
 * The edit between two values of the text, with the caret after it as a hint (typing "a" after
 * an "a" is ambiguous from the text alone). Any input: typing, deleting, cutting, undo, IME.
 */
export function editBetween(before: string, after: string, caretAfter?: number): Edit {
  const max = Math.min(before.length, after.length)
  let p = 0
  while (p < max && before[p] === after[p]) p++
  const grew = after.length - before.length
  // The inserted text ends at the caret, so it can't start later than caret - grown length.
  if (caretAfter !== undefined && grew > 0) p = Math.max(0, Math.min(p, caretAfter - grew))
  let s = 0
  while (s < max - p && before[before.length - 1 - s] === after[after.length - 1 - s]) s++
  return { start: p, removed: before.length - p - s, inserted: after.length - p - s }
}

/** Overlapping or touching ranges become one; empty ones are kept (the mark stays). */
export function mergeRanges(ranges: Range[]): Range[] {
  const out: Range[] = []
  for (const r of [...ranges].sort((a, b) => a.start - b.start || a.end - b.end)) {
    const last = out[out.length - 1]
    if (last && r.start < last.end) last.end = Math.max(last.end, r.end)
    else if (last && r.start === last.end && r.end > r.start && last.end > last.start) last.end = r.end
    else out.push({ ...r })
  }
  return out
}

/**
 * Moves ranges for one edit. Before a range: it shifts. After it: unchanged. Inside or across
 * it: it grows or shrinks to cover what is there now, so text typed over pasted text stays
 * marked, and a range whose text is all deleted stays as an empty mark.
 */
export function adjustRanges(ranges: Range[], e: Edit): Range[] {
  const end = e.start + e.removed
  const delta = e.inserted - e.removed
  return mergeRanges(ranges.map(r => {
    // Ends at or before the edit: typing right after a range doesn't join it.
    if (r.end <= e.start) return r
    // Starts at or after the edit's end: typing right before a range shifts it.
    if (r.start >= end) return { start: r.start + delta, end: r.end + delta }
    // Inside or across it.
    const start = Math.min(r.start, e.start)
    const stop = r.end > end ? r.end + delta : e.start + e.inserted
    return { start, end: Math.max(start, stop) }
  }))
}

/**
 * Input that puts text in the box which you may not have typed: a paste, a drop, an
 * autocorrect or spelling replacement, a yank, and undo or redo (which can bring back pasted
 * text whose range was already gone). What they insert is marked as pasted.
 */
export const PASTED_INPUTS: ReadonlySet<string> = new Set([
  'insertFromPaste', 'insertFromPasteAsQuotation', 'insertFromDrop', 'insertReplacementText', 'insertFromYank', 'historyUndo', 'historyRedo',
])

/**
 * The ranges after one change to the box. `inputType` is the browser's (InputEvent.inputType);
 * `paste` is the selection a paste replaced, when the paste event saw it. Ranges are never
 * dropped, not even when the box is emptied: an empty range stays as a mark (the server reads
 * one as "the whole text"), so pasting, clearing and undoing can't send pasted text unmarked.
 * Only a send or the Clear button starts a fresh draft.
 */
export function nextRanges(ranges: Range[], change: { before: string; after: string; caret: number; inputType?: string | null; paste?: { start: number; end: number } | null; dropped?: boolean }): Range[] {
  const { before, after, caret, inputType, paste } = change
  if (paste && (!inputType || inputType.startsWith('insertFromPaste'))) {
    // From the textarea's own caret, never the clipboard's length (\r\n on Windows).
    return mergeRanges([...adjustRanges(ranges, pasteEdit(paste, caret)), rangeFromSelection(paste, caret)])
  }
  const edit = editBetween(before, after, caret)
  const moved = adjustRanges(ranges, edit)
  const marks = (inputType ? PASTED_INPUTS.has(inputType) : false) || !!change.dropped
  if (marks && edit.inserted > 0) return mergeRanges([...moved, { start: edit.start, end: edit.start + edit.inserted }])
  return moved
}

/** What the textarea holds after inserting text: \r\n and lone \r become \n, as a browser does. */
export function insertAsTextarea(value: string, sel: { start: number; end: number }, inserted: string): { value: string; caret: number } {
  const clean = inserted.replace(/\r\n?/g, '\n')
  return { value: value.slice(0, sel.start) + clean + value.slice(sel.end), caret: sel.start + clean.length }
}

/** At most this many ranges go to the server (lib/company/router.ts MAX_RANGES). */
export const MAX_SENT_RANGES = 20

/**
 * What the Ask bar sends. `allPasted` (a fill from a marked decision or ask) marks the whole
 * text and wins over the ranges. Ranges are clipped to the text; past 20, they become one that
 * covers them all, so nothing pasted is ever sent unmarked.
 */
export function askBody(input: { text: string; exec: string | null; answers: string | null; threadId: string | null; ranges: Range[]; allPasted: boolean }) {
  const len = input.text.length
  let pasted: Range[] = input.allPasted
    ? [{ start: 0, end: len }]
    : mergeRanges(input.ranges.map(r => ({ start: Math.min(Math.max(0, r.start), len), end: Math.min(Math.max(0, r.end), len) })))
  if (pasted.length > MAX_SENT_RANGES) pasted = [{ start: pasted[0].start, end: Math.max(...pasted.map(r => r.end)) }]
  return { text: input.text, exec: input.exec, answers: input.answers, threadId: input.threadId, pasted }
}

/** Whether the bar holds pasted text (or a whole text marked as pasted). */
export const hasPasted = (ranges: Range[], allPasted: boolean) => allPasted || ranges.length > 0

/** An ask's page in the path (/asks/<id>): the thread a reply goes to, or null. */
export function threadFromPath(path: string | null | undefined): string | null {
  const m = /^\/asks\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/?$/i.exec(path ?? '')
  return m ? m[1].toLowerCase() : null
}
