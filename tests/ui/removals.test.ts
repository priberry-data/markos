import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { read, rel, sourceFiles } from './source'

// Slice 3b-7: what was removed stays removed. A source scan, with Windows line endings turned
// into plain ones so a checkout on any system reads the same. No table is dropped here: the
// approvals and needs_you_marks tables stay until Slice 5, unread and unwritten by the app.

const repo = path.resolve(__dirname, '../..')
const text = (f: string) => read(f).replace(/\r\n?/g, '\n')
const code = () => sourceFiles('lib', 'app', 'components')

describe('the removals', () => {
  it('the old assistant and the unused database types file are gone', () => {
    for (const f of ['lib/engine/assistant.ts', 'lib/supabase/types.ts']) expect(fs.existsSync(path.join(repo, f)), f).toBe(false)
    const hits = code().filter(f => /@\/lib\/engine\/assistant|@\/lib\/supabase\/types/.test(text(f))).map(rel)
    expect(hits).toEqual([])
  })

  it('nothing in lib/, app/ or components/ reads or writes needs_you_marks (3a-4, D19)', () => {
    const hits = code().filter(f => /from\(\s*['"`]needs_you_marks['"`]\s*\)/.test(text(f))).map(rel)
    expect(hits).toEqual([])
  })

  it('nothing writes the old approvals table', () => {
    const hits = code().filter(f => /from\(\s*['"`]approvals['"`]\s*\)\s*\.\s*(update|insert|upsert)\(/.test(text(f))).map(rel)
    expect(hits).toEqual([])
  })

  it('app/globals.css has no dark-only helper classes, and every dark colour has a light twin', () => {
    const css = text(path.join(repo, 'app/globals.css'))
    for (const gone of ['.glass', '.gradient-text', '.gradient-border', '.agent-pulse', '--agent-']) expect(css, gone).not.toContain(gone)
    // No `.dark { ... }` block: the theme switches on [data-theme="dark"], with a :root twin.
    expect(css).not.toMatch(/(^|\n)\s*\.dark\s*[{,]/)
    const block = (sel: string) => {
      const at = css.indexOf(`${sel} {`)
      return at < 0 ? '' : css.slice(at, css.indexOf('}', at))
    }
    const vars = (b: string) => [...b.matchAll(/(--[\w-]+)\s*:/g)].map(m => m[1])
    const dark = vars(block(':root[data-theme="dark"]'))
    expect(dark.length).toBeGreaterThan(5)
    const light = new Set(vars(block(':root')))
    for (const v of dark) expect(light.has(v), v).toBe(true)
  })
})
