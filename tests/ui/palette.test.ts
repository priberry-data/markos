// Slice 5b-1 (D48): the Cmd/Ctrl+K palette. The key on each platform and its guards; the
// commands, which can only go somewhere or Pause; and the palette renders nothing until opened.
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { PAUSE_LABEL, commands, filterCommands, moveActive, paletteKey, platformOf, searchable, closesPalette } from '@/lib/ui/palette'
import { Palette } from '@/components/shell/palette'
import { readSource } from '../source'
import { repo } from './pages'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, refresh: () => {}, replace: () => {}, back: () => {}, prefetch: () => {} }),
  usePathname: () => '/',
}))

const base = { paused: false, seats: [{ key: 'chief_of_staff' }, { key: 'cmo' }, { key: 'data' }], products: [{ id: 'p1', name: 'Tare' }] }

describe('the palette key', () => {
  it('is Cmd+K on a Mac and Ctrl+K on Windows and Linux', () => {
    expect(paletteKey({ key: 'k', metaKey: true }, 'mac')).toBe(true)
    expect(paletteKey({ key: 'K', metaKey: true }, 'mac')).toBe(true)
    expect(paletteKey({ key: 'k', ctrlKey: true }, 'mac')).toBe(false)
    expect(paletteKey({ key: 'k', ctrlKey: true }, 'other')).toBe(true)
    expect(paletteKey({ key: 'k', metaKey: true }, 'other')).toBe(false)
    expect(platformOf('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)')).toBe('mac')
    expect(platformOf('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')).toBe('other')
    expect(platformOf('Mozilla/5.0 (X11; Linux x86_64)')).toBe('other')
  })

  it('takes no other modifier, nothing during an input method, and no other letter', () => {
    for (const p of ['mac', 'other'] as const) {
      const mod = p === 'mac' ? { metaKey: true } : { ctrlKey: true }
      expect(paletteKey({ key: 'k', ...mod, shiftKey: true }, p)).toBe(false)
      expect(paletteKey({ key: 'k', ...mod, altKey: true }, p)).toBe(false)
      expect(paletteKey({ key: 'k', metaKey: true, ctrlKey: true }, p)).toBe(false)
      expect(paletteKey({ key: 'k', ...mod, isComposing: true }, p)).toBe(false)
      expect(paletteKey({ key: 'j', ...mod }, p)).toBe(false)
      expect(paletteKey({ key: 'k' }, p)).toBe(false)
    }
  })

  it('works from inside the Ask bar and any other box (unlike "/")', () => {
    expect(paletteKey({ key: 'k', ctrlKey: true, tagName: 'INPUT' }, 'other')).toBe(true)
    expect(paletteKey({ key: 'k', metaKey: true, tagName: 'TEXTAREA', isContentEditable: true }, 'mac')).toBe(true)
  })

  it('Escape closes it, except while an input method is composing', () => {
    expect(closesPalette({ key: 'Escape' })).toBe(true)
    expect(closesPalette({ key: 'Escape', isComposing: true })).toBe(false)
    expect(closesPalette({ key: 'Enter' })).toBe(false)
  })
})

describe('the commands', () => {
  it('go to every main place, each seat room and each Settings section', () => {
    const list = commands(base)
    const hrefs = list.map(c => c.href)
    for (const h of ['/', '/asks', '/review', '/team', '/what-happened', '/settings', '/team/cmo', '/team/data', '/settings#your-ai', '/settings#spend']) expect(hrefs).toContain(h)
    // One product: Settings → Your product covers it.
    expect(hrefs.some(h => h?.startsWith('/products/'))).toBe(false)
    // Two: each product's own page, a route that exists (Products tabs moved to Slice 6).
    const two = commands({ ...base, products: [{ id: 'p1', name: 'Tare' }, { id: 'p2', name: 'Crumple' }] }).map(c => c.href)
    expect(two.filter(h => h?.startsWith('/products/'))).toEqual(['/products/p1/edit', '/products/p2/edit'])
    expect(readSource('app/(dashboard)/products/[id]/edit/page.tsx')).toContain('export default')
  })

  it('a seat that isn’t one is left out; the week page shows only once it exists', () => {
    const list = commands({ ...base, seats: [...base.seats, { key: 'ea' }] })
    expect(list.some(c => c.href === '/team/ea')).toBe(false)
    expect(list.some(c => c.href === '/what-happened/week')).toBe(false)
    expect(commands({ ...base, week: true }).some(c => c.href === '/what-happened/week')).toBe(true)
  })

  it('Pause is the only action, and it isn’t offered while Paused', () => {
    const list = commands(base)
    const actions = list.filter(c => c.action)
    expect(actions.map(c => c.action)).toEqual(['pause'])
    expect(actions[0].label).toBe(PAUSE_LABEL)
    expect(commands({ ...base, paused: true }).some(c => c.action)).toBe(false)
    // Every other command goes somewhere inside MarkOS.
    for (const c of list.filter(c => !c.action)) expect(c.href).toMatch(/^\/(?!\/)/)
  })

  it('holds no approve, send, post, resume, run or free-text command (source check)', () => {
    const src = readSource(join(repo, 'lib/ui/palette.ts'))
    const start = src.indexOf('export function commands(')
    const body = src.slice(start, src.indexOf('\n}\n', start))
    expect(body.length).toBeGreaterThan(200)
    for (const word of [/approve/i, /\bsend/i, /\bpost/i, /resume/i, /\brun\b/i, /night/i, /\/api\//, /fetch\(/, /text:/]) expect(body, String(word)).not.toMatch(word)
    expect(src).toMatch(/export type PaletteAction = 'pause'\n/)
    // The component posts to the existing Pause route only, and to no other change route.
    const ui = readSource(join(repo, 'components/shell/palette.tsx'))
    const posts = [...ui.matchAll(/fetch\('([^']+)', \{ method: 'POST'/g)].map(m => m[1])
    expect(posts).toEqual(['/api/controls/pause'])
    expect(ui).not.toMatch(/method: '(PUT|PATCH|DELETE)'/)
    // It focuses only its own input, and on Escape the element that had focus before; never a card it finds.
    expect([...ui.matchAll(/\.focus\(\)/g)].length).toBe(2)
    expect(ui).toContain('input.current?.focus()')
    expect(ui).not.toMatch(/querySelector|getElementById|data-review/)
  })

  it('typing filters at once; arrows wrap; search waits for two characters', () => {
    const list = commands(base)
    expect(filterCommands(list, 'spend').map(c => c.href)).toEqual(['/settings#spend'])
    expect(filterCommands(list, '').length).toBe(list.length)
    expect(filterCommands(list, 'zzzz')).toEqual([])
    expect(moveActive(0, 3, 'ArrowDown')).toBe(1)
    expect(moveActive(2, 3, 'ArrowDown')).toBe(0)
    expect(moveActive(0, 3, 'ArrowUp')).toBe(2)
    expect(moveActive(0, 0, 'ArrowDown')).toBe(-1)
    expect(searchable('a')).toBe(false)
    expect(searchable(' ab ')).toBe(true)
  })
})

describe('the palette on the page', () => {
  it('renders nothing until it is opened', () => {
    expect(renderToStaticMarkup(createElement(Palette, { state: base }))).toBe('')
  })

  it('is mounted beside Keys in the dashboard layout', () => {
    const src = readSource(join(repo, 'app/(dashboard)/layout.tsx'))
    expect(src).toMatch(/<Keys \/>\s*\n\s*<Palette /)
  })
})
