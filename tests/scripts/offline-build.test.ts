import { describe, expect, it } from 'vitest'
import { readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { readSource } from '../source'

// Building MarkOS must need no network: a fresh install behind a firewall, offline, or on a flaky
// connection failed at "Failed to fetch Inter from Google Fonts" (Slice 6b CI, macos-15-intel).
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((n) => {
    const p = join(dir, n)
    return statSync(p).isDirectory() ? files(p) : /\.(tsx?|css)$/.test(n) ? [p] : []
  })

describe('the build needs no network', () => {
  it('no Google font loader or font host anywhere in the app', () => {
    for (const dir of ['app', 'components', 'lib']) {
      for (const f of files(dir)) {
        const s = readSource(f)
        expect(s.includes('next/font/google'), f).toBe(false)
        expect(/fonts\.(googleapis|gstatic)\.com/.test(s), f).toBe(false)
      }
    }
  })

  it('the README says so: no font is fetched at build time (review 6b round 8)', () => {
    const readme = readSource('README.md')
    expect(/\bInter\b|next\/font|Google Fonts/.test(readme)).toBe(false)
    expect(readme).toMatch(/the computer’s own typeface/)
    expect(readme).toMatch(/build needs no network/)
  })
})
