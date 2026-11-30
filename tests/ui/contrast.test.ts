// Text contrast (design §9 Look: 4.5:1). Reads the MarkOS colour tokens from app/globals.css,
// light (:root) and dark (:root[data-theme="dark"]), and checks every text colour against both
// backgrounds, and white on the accent buttons. mk-faint fails this in both themes, so
// tests/ui/look.test.ts keeps it off text on the new screens.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { repo } from './pages'

const css = readFileSync(join(repo, 'app/globals.css'), 'utf8')

/** The --mk-* tokens of the first block whose selector is exactly `selector` and that defines --mk-bg. */
function tokens(selector: string): Record<string, string> {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  for (const m of css.matchAll(new RegExp(`(?:^|\\n)\\s*${esc}\\s*\\{([^}]*)\\}`, 'g'))) {
    if (!/--mk-bg\s*:/.test(m[1])) continue
    return Object.fromEntries([...m[1].matchAll(/--(mk-[\w-]+)\s*:\s*(#[0-9a-fA-F]{6})\s*;/g)].map(t => [t[1], t[2].toLowerCase()]))
  }
  throw new Error(`No ${selector} block with --mk-bg in app/globals.css`)
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map(v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p)
  return (x + 0.05) / (y + 0.05)
}

const THEMES = { light: tokens(':root'), dark: tokens(':root[data-theme="dark"]') }
const TEXT = ['mk-text', 'mk-body', 'mk-muted', 'mk-accent-soft', 'mk-ok', 'mk-warn', 'mk-bad']
const BACKGROUNDS = ['mk-bg', 'mk-card']
const BUTTONS = ['mk-accent', 'mk-accent-strong']
/** Edges that show where a control is (WCAG 1.4.11): 3:1 on the page and on cards. */
const CONTROL_EDGES = ['mk-control-line']

describe('contrast', () => {
  it('measures the way WCAG does', () => {
    expect(contrast('#000000', '#ffffff')).toBeCloseTo(21, 5)
    expect(contrast('#767676', '#ffffff')).toBeGreaterThanOrEqual(4.5)
    expect(contrast('#777777', '#ffffff')).toBeLessThan(4.5)
  })

  for (const [theme, t] of Object.entries(THEMES)) {
    it(`${theme}: every token the checks need is defined`, () => {
      for (const k of [...TEXT, ...BACKGROUNDS, ...BUTTONS, ...CONTROL_EDGES, 'mk-on-bad']) expect(t[k], `${theme} --${k}`).toMatch(/^#[0-9a-f]{6}$/)
    })

    it(`${theme}: text colours are at least 4.5:1 on the page and on cards`, () => {
      const low = TEXT.flatMap(fg => BACKGROUNDS.map(bg => [fg, bg, contrast(t[fg], t[bg])] as const)).filter(([, , r]) => r < 4.5)
        .map(([fg, bg, r]) => `${fg} on ${bg}: ${r.toFixed(2)}`)
      expect(low).toEqual([])
    })

    it(`${theme}: white text is at least 4.5:1 on accent buttons`, () => {
      for (const b of BUTTONS) expect(contrast('#ffffff', t[b]), `white on ${b}`).toBeGreaterThanOrEqual(4.5)
    })

    it(`${theme}: form fields and secondary buttons have edges of at least 3:1`, () => {
      for (const e of CONTROL_EDGES) for (const bg of BACKGROUNDS) expect(contrast(t[e], t[bg]), `${e} on ${bg}`).toBeGreaterThanOrEqual(3)
    })

    it(`${theme}: the listening mic’s icon (mk-on-bad on mk-bad) is at least 4.5:1`, () => {
      expect(contrast(t['mk-on-bad'], t['mk-bad'])).toBeGreaterThanOrEqual(4.5)
    })
  }
})
