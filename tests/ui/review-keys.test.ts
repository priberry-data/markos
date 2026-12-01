import { describe, expect, it } from 'vitest'
import { KEY_STRIP, reviewKey, type ReviewCard } from '@/lib/ui/review-keys'
import { read, rel, sourceFiles } from './source'

// Slice 5a-4 (D42): Review's keys. Pure: the guards and which card each key acts on.

const post: ReviewCard = { kind: 'post', batchable: true }
// A key pressed with focus on a card in the list that is on screen, unless a test says otherwise.
const k = (key: string, extra: Record<string, unknown> = {}) => ({ key, inList: true, cardVisible: true, ...extra })

describe('reviewKey', () => {
  it('maps each key on a post that may go in Approve all', () => {
    expect(['a', 'e', 'c', 'r', 's', 'x', 'j', 'k', 'ArrowDown', 'ArrowUp', 'A'].map(x => reviewKey(k(x), post)))
      .toEqual(['approve', 'edit', 'changes', 'reject', 'snooze', 'select', 'next', 'previous', 'next', 'previous', 'approve'])
    expect(reviewKey(k('q'), post)).toBeNull()
  })

  it('does nothing while typing, with a modifier, during IME composition, or after another handler', () => {
    for (const extra of [{ tagName: 'INPUT' }, { tagName: 'textarea' }, { tagName: 'SELECT' }, { isContentEditable: true }, { metaKey: true }, { ctrlKey: true }, { altKey: true }, { isComposing: true }, { defaultPrevented: true }]) {
      expect(reviewKey(k('a', extra), post), JSON.stringify(extra)).toBeNull()
      expect(reviewKey(k('j', extra), post), JSON.stringify(extra)).toBeNull()
    }
    // Shift: J/K still move; A with Shift does nothing.
    expect(reviewKey(k('J', { shiftKey: true }), post)).toBe('next')
    expect(reviewKey(k('A', { shiftKey: true }), post)).toBeNull()
  })

  it('a held key does nothing after its first press (5a review)', () => {
    for (const x of ['a', 'x', 'j', 'ArrowDown', 's']) expect(reviewKey(k(x, { repeat: true }), post), x).toBeNull()
  })

  it('the arrow keys move only while focus is inside the review list; J/K anywhere (5a review)', () => {
    expect(reviewKey(k('ArrowDown', { inList: false }), null)).toBeNull()
    expect(reviewKey(k('ArrowUp', { inList: false }), post)).toBeNull()
    expect(reviewKey(k('ArrowDown'), post)).toBe('next')
    expect(reviewKey(k('j', { inList: false }), null)).toBe('next')
    // Never in a field, list or not.
    expect(reviewKey(k('ArrowDown', { tagName: 'TEXTAREA' }), post)).toBeNull()
    expect(reviewKey(k('ArrowDown', { isContentEditable: true }), post)).toBeNull()
  })

  it('A and X act only on a focused card at least partly on screen (5a review)', () => {
    expect(reviewKey(k('a', { cardVisible: false }), post)).toBeNull()
    expect(reviewKey(k('x', { cardVisible: false }), post)).toBeNull()
    // The other keys open the card's own controls, which the browser scrolls into view.
    expect(reviewKey(k('e', { cardVisible: false }), post)).toBe('edit')
  })

  it('the page passes repeat, the list and the card on screen to the one decider', () => {
    const keys = read(sourceFiles('components').find(f => rel(f) === 'components/review/keys.tsx')!)
    expect(keys).toMatch(/repeat: e\.repeat, inList: !!active\?\.closest\(LIST\), cardVisible: !!card && onScreen\(card\)/)
    expect(keys).toContain('data-review-list=""')
  })

  it('needs a focused card for every key but J/K', () => {
    for (const x of ['a', 'e', 'c', 'r', 's', 'x']) expect(reviewKey(k(x), null), x).toBeNull()
    expect(reviewKey(k('j'), null)).toBe('next')
  })

  it('A and X do nothing on outreach, a pitch, a customer reply, or a post that is flagged, unchecked, marked or may have gone out', () => {
    const cards: ReviewCard[] = [{ kind: 'outreach', batchable: true }, { kind: 'pitch', batchable: true }, { kind: 'reply', batchable: true }, { kind: 'post', batchable: false }]
    for (const c of cards) {
      expect(reviewKey(k('a'), c), c.kind).toBeNull()
      expect(reviewKey(k('x'), c), c.kind).toBeNull()
      expect(reviewKey(k('e'), c), c.kind).toBe('edit')
    }
    expect(reviewKey(k('s'), { kind: 'outreach', batchable: false })).toBe('snooze')
    expect(reviewKey(k('s'), { kind: 'reply', batchable: false })).toBeNull()
  })

  it('the page marks a post batchable only through batchable(); the strip names every key', () => {
    const page = read(sourceFiles('app').find(f => rel(f) === 'app/(dashboard)/review/page.tsx')!)
    expect(page).toMatch(/data-batchable=\{canBatch\(p\) \? '1' : '0'\}/)
    expect(page).toMatch(/const canBatch = .*batchable\(p\.check/)
    expect(page).toMatch(/data-kind="outreach"[^>]*data-batchable="0"/)
    expect(KEY_STRIP.map(([key]) => key).join(' ')).toBe('J / K A E C R S X')
    // The keys call the routes the buttons call: no other endpoint.
    const keys = read(sourceFiles('components').find(f => rel(f) === 'components/review/keys.tsx')!)
    expect([...keys.matchAll(/'\/api\/[^']*'|`\/api\/[^`]*`/g)].map(m => m[0]).sort()).toEqual(["'/api/items/content/bulk'", '`/api/items/${el.dataset.kind === \'outreach\' ? \'outreach\' : \'content\'}/${el.dataset.id}`'])
  })
})
