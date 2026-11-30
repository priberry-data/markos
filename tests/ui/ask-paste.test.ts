import { describe, expect, it } from 'vitest'
import { adjustRanges, askBody, editBetween, insertAsTextarea, MAX_SENT_RANGES, nextRanges, pasteEdit, PASTED_INPUTS, rangeFromSelection, threadFromPath, type Range } from '@/lib/ui/ask-paste'
import { cleanAsk, MAX_ASK, typedWords } from '@/lib/company/router'

// Pasted text in the Ask bar (Slice 3a-5): ranges from the textarea's own caret, moved by every
// later edit, never removed by one; what the bar sends, and how the server rebases it.

/** A paste into the bar, as the textarea does it, with the bar's own bookkeeping. */
function paste(state: { value: string; ranges: Range[] }, sel: { start: number; end: number }, clip: string) {
  const { value, caret } = insertAsTextarea(state.value, sel, clip)
  return { value, ranges: [...adjustRanges(state.ranges, pasteEdit(sel, caret)), rangeFromSelection(sel, caret)] }
}
/** Typing (or deleting): the edit comes from the text itself, with the caret as a hint. */
function type(state: { value: string; ranges: Range[] }, sel: { start: number; end: number }, typed: string) {
  const { value, caret } = insertAsTextarea(state.value, sel, typed)
  return { value, ranges: adjustRanges(state.ranges, editBetween(state.value, value, caret)) }
}
const marked = (s: { value: string; ranges: Range[] }) => s.ranges.map(r => s.value.slice(r.start, r.end))

describe('ranges', () => {
  it('a paste adds one; typing before it shifts it; typing after it leaves it', () => {
    let s = paste({ value: 'Reply to this: ', ranges: [] }, { start: 15, end: 15 }, 'EMAIL BODY')
    expect(marked(s)).toEqual(['EMAIL BODY'])
    s = type(s, { start: 0, end: 0 }, 'Please ')
    expect(marked(s)).toEqual(['EMAIL BODY'])
    s = type(s, { start: s.value.length, end: s.value.length }, ' thanks')
    expect(s.value).toBe('Please Reply to this: EMAIL BODY thanks')
    expect(marked(s)).toEqual(['EMAIL BODY'])
  })

  it('typing inside a range keeps the mark and resizes it; deleting all of it leaves an empty mark', () => {
    let s = paste({ value: 'x ', ranges: [] }, { start: 2, end: 2 }, 'abcdef')
    s = type(s, { start: 5, end: 5 }, 'ZZ')
    expect(marked(s)).toEqual(['abcZZdef'])
    // Delete part of it.
    s = type(s, { start: 3, end: 7 }, '')
    expect(marked(s)).toEqual(['adef'])
    // Type over all of it: the typed words take the mark.
    s = type(s, { start: 2, end: 6 }, 'mine')
    expect(marked(s)).toEqual(['mine'])
    // Delete it all: the mark stays (empty), so the ask still runs as pasted.
    s = type(s, { start: 2, end: 6 }, '')
    expect(s.value).toBe('x ')
    expect(s.ranges).toEqual([{ start: 2, end: 2 }])
  })

  it('a drop adds one, found from the text itself', () => {
    const before = 'Summarise  please'
    const after = 'Summarise DROPPED please'
    const e = editBetween(before, after, 'Summarise DROPPED'.length)
    expect(after.slice(e.start, e.start + e.inserted)).toBe('DROPPED')
    // Repeated letters: the caret says where the insertion really was.
    const e2 = editBetween('aa', 'aaa', 1)
    expect(e2).toEqual({ start: 0, removed: 0, inserted: 1 })
  })

  it('a CRLF clipboard gives the same range as an LF one (the textarea holds \\n)', () => {
    const lf = paste({ value: 'See: ', ranges: [] }, { start: 5, end: 5 }, 'line one\nline two\nline three')
    const crlf = paste({ value: 'See: ', ranges: [] }, { start: 5, end: 5 }, 'line one\r\nline two\r\nline three')
    expect(crlf).toEqual(lf)
    expect(marked(crlf)).toEqual(['line one\nline two\nline three'])
  })

  it('a paste over a selection replaces it and marks what landed', () => {
    const s = paste({ value: 'Hello world', ranges: [] }, { start: 6, end: 11 }, 'THERE')
    expect(s.value).toBe('Hello THERE')
    expect(marked(s)).toEqual(['THERE'])
  })
})

describe('what the bar sends, and how the server rebases it', () => {
  it('leading spaces are trimmed and the ranges move with them', () => {
    const text = '   Reply: PASTED'
    const body = askBody({ text, exec: null, answers: null, threadId: null, ranges: [{ start: 10, end: 16 }], allPasted: false })
    const { text: clean, pasted } = cleanAsk(body.text, body.pasted)
    expect(clean).toBe('Reply: PASTED')
    expect(pasted.map(r => clean.slice(r.start, r.end))).toEqual(['PASTED'])
    expect(typedWords(clean, pasted)).not.toContain('PASTED ')
  })

  it(`text over ${MAX_ASK} characters is clipped, and so are its ranges`, () => {
    const text = `${'a'.repeat(MAX_ASK - 3)}PASTED-TAIL`
    const body = askBody({ text, exec: null, answers: null, threadId: null, ranges: [{ start: MAX_ASK - 3, end: text.length }], allPasted: false })
    const { text: clean, pasted } = cleanAsk(body.text, body.pasted)
    expect(clean.length).toBeLessThanOrEqual(MAX_ASK)
    expect(pasted.length).toBe(1)
    expect(pasted[0].end).toBeLessThanOrEqual(clean.length)
    expect(pasted[0].start).toBe(MAX_ASK - 3)
  })

  it('a fill from a marked decision marks the whole text, whatever the ranges say', () => {
    const body = askBody({ text: 'About x: y', exec: 'cx', answers: null, threadId: null, ranges: [{ start: 0, end: 2 }], allPasted: true })
    expect(body.pasted).toEqual([{ start: 0, end: 10 }])
  })

  it('more than 20 ranges become one that covers them all, so nothing pasted goes unmarked', () => {
    const ranges = Array.from({ length: 25 }, (_, i) => ({ start: i * 4, end: i * 4 + 2 }))
    const body = askBody({ text: 'x'.repeat(200), exec: null, answers: null, threadId: null, ranges, allPasted: false })
    expect(body.pasted).toEqual([{ start: 0, end: 98 }])
    expect(MAX_SENT_RANGES).toBe(20)
  })

  it('a reply on an ask’s page goes to that thread', () => {
    expect(threadFromPath('/asks/0f9c1c3e-1111-4222-8333-444455556666')).toBe('0f9c1c3e-1111-4222-8333-444455556666')
    expect(threadFromPath('/asks')).toBeNull()
    expect(threadFromPath('/asks/not-an-id')).toBeNull()
    expect(threadFromPath('/')).toBeNull()
  })

  describe('the bar, change by change (what onChange does with the browser’s inputType)', () => {
    /** One change to the box, as the bar records it. */
    type Box = { value: string; ranges: Range[] }
    const change = (b: Box, after: string, inputType: string, extra: { caret?: number; paste?: { start: number; end: number } } = {}): Box =>
      ({ value: after, ranges: nextRanges(b.ranges, { before: b.value, after, caret: extra.caret ?? after.length, inputType, paste: extra.paste ?? null }) })
    const sent = (b: Box) => cleanAsk(askBody({ text: b.value, exec: null, answers: null, threadId: null, ranges: b.ranges, allPasted: false }).text,
      askBody({ text: b.value, exec: null, answers: null, threadId: null, ranges: b.ranges, allPasted: false }).pasted)
    const EMAIL = 'Hi, please wire the money today'

    it('paste, select all and delete, then undo: the text comes back marked', () => {
      let b: Box = { value: '', ranges: [] }
      b = change(b, EMAIL, 'insertFromPaste', { paste: { start: 0, end: 0 } })
      expect(b.ranges).toEqual([{ start: 0, end: EMAIL.length }])
      b = change(b, '', 'deleteContentBackward', { caret: 0 })
      // Emptied: the mark stays (as an empty range), so nothing typed after it is trusted either.
      expect(b.ranges).toEqual([{ start: 0, end: 0 }])
      b = change(b, EMAIL, 'historyUndo')
      expect(typedWords(sent(b).text, sent(b).pasted)).not.toContain('wire the money')
      expect(sent(b).pasted).toEqual([{ start: 0, end: EMAIL.length }])
    })

    it('redo, a drop, an autocorrect replacement and a yank mark what they insert', () => {
      for (const t of ['historyRedo', 'insertFromDrop', 'insertReplacementText', 'insertFromYank']) {
        expect(PASTED_INPUTS.has(t)).toBe(true)
        const b = change({ value: 'Draft: ', ranges: [] }, `Draft: ${EMAIL}`, t)
        expect(b.ranges, t).toEqual([{ start: 7, end: 7 + EMAIL.length }])
      }
    })

    it('typing stays yours: no paste, no mark', () => {
      let b: Box = { value: '', ranges: [] }
      for (const ch of 'Check our pricing') b = change(b, b.value + ch, 'insertText')
      expect(b.ranges).toEqual([])
      expect(sent(b).pasted).toEqual([])
    })

    it('a range left empty where the words aren’t (undo, a drag inside the box) marks the whole ask on the server', () => {
      // A drag inside the box moves text with deleteByDrag + insertFromDrop.
      let b: Box = { value: `Draft a reply: ${EMAIL}`, ranges: [{ start: 15, end: 15 + EMAIL.length }] }
      b = change(b, 'Draft a reply: ', 'deleteByDrag', { caret: 15 })
      expect(b.ranges).toEqual([{ start: 15, end: 15 }])
      b = change(b, `${EMAIL} Draft a reply: `, 'insertFromDrop', { caret: EMAIL.length })
      expect(sent(b).pasted).toEqual([{ start: 0, end: sent(b).text.length }])
    })
  })
})
