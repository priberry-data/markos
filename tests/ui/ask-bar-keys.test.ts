import { describe, expect, it } from 'vitest'
import { shouldFocusAskBar, type KeyInfo } from '@/lib/ui/keys'

describe('"/" focuses the Ask bar', () => {
  const cases: Array<[string, KeyInfo, boolean]> = [
    ['"/" on the page', { key: '/', tagName: 'BODY' }, true],
    ['"/" on a link', { key: '/', tagName: 'A' }, true],
    ['"/" with Shift (some layouts need it)', { key: '/', shiftKey: true, tagName: 'BODY' }, true],
    ['another key', { key: 'a', tagName: 'BODY' }, false],
    ['"/" in an input', { key: '/', tagName: 'INPUT' }, false],
    ['"/" in a textarea (the bar itself)', { key: '/', tagName: 'TEXTAREA' }, false],
    ['"/" in a select', { key: '/', tagName: 'select' }, false],
    ['"/" in an editable area', { key: '/', tagName: 'DIV', isContentEditable: true }, false],
    ['Cmd+/', { key: '/', metaKey: true, tagName: 'BODY' }, false],
    ['Ctrl+/', { key: '/', ctrlKey: true, tagName: 'BODY' }, false],
    ['Alt+/', { key: '/', altKey: true, tagName: 'BODY' }, false],
    ['while composing (IME)', { key: '/', isComposing: true, tagName: 'BODY' }, false],
    ['already handled', { key: '/', defaultPrevented: true, tagName: 'BODY' }, false],
    ['no focused element', { key: '/' }, true],
  ]
  for (const [name, e, want] of cases) it(name, () => expect(shouldFocusAskBar(e)).toBe(want))
})
