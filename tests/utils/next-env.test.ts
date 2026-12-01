import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { nextEnv } from '../../scripts/next-env.mjs'
import { readSource } from '../source'

// Next.js sends anonymous usage telemetry from `next build` and `next start` unless
// NEXT_TELEMETRY_DISABLED is set. MarkOS runs both on the founder's computer, so every place
// that starts Next must carry it: markos.mjs (Mac, Windows and Linux, and the Windows and Linux
// shortcuts, which run `markos.mjs open`) and lib-start.sh (the Mac's Desktop app and night shift).
const root = path.resolve(__dirname, '../..')
const read = (f: string) => readSource(path.join(root, f))

describe('Next.js telemetry is off wherever MarkOS starts Next', () => {
  it('nextEnv adds NEXT_TELEMETRY_DISABLED=1 and keeps everything else', () => {
    const env = nextEnv({ PATH: '/usr/bin', MARKOS_HOME: '/tmp/m' })
    expect(env.NEXT_TELEMETRY_DISABLED).toBe('1')
    expect(env.PATH).toBe('/usr/bin')
    expect(env.MARKOS_HOME).toBe('/tmp/m')
  })

  it('nextEnv wins over a value the user set to something else', () => {
    expect(nextEnv({ NEXT_TELEMETRY_DISABLED: '' }).NEXT_TELEMETRY_DISABLED).toBe('1')
    expect(nextEnv({}).NEXT_TELEMETRY_DISABLED).toBe('1')
  })

  it('markos.mjs: every spawn of next passes env: nextEnv()', () => {
    const lines = read('scripts/markos.mjs').split('\n').filter(l => /spawn(Sync)?\(NODE, \[NEXT\b/.test(l))
    expect(lines.length).toBeGreaterThanOrEqual(2) // build and start
    for (const l of lines) expect(l, l.trim()).toMatch(/env: nextEnv\(\)/)
  })

  it('lib-start.sh exports NEXT_TELEMETRY_DISABLED=1 before it builds or starts next', () => {
    const src = read('scripts/lib-start.sh')
    const exportAt = src.search(/^export NEXT_TELEMETRY_DISABLED=1\r?$/m)
    expect(exportAt).toBeGreaterThan(-1)
    const runs = [...src.matchAll(/"\$NEXT" (build|start)\b/g)]
    expect(runs.length).toBeGreaterThanOrEqual(2)
    for (const r of runs) expect(r.index!).toBeGreaterThan(exportAt)
  })

  it('no other script starts next on its own', () => {
    const scripts = fs.readdirSync(path.join(root, 'scripts')).filter(f => /\.(sh|mjs)$/.test(f) && !['markos.mjs', 'lib-start.sh'].includes(f))
    for (const f of scripts) {
      const hits = read(`scripts/${f}`).split('\n').filter(l => /next\/dist\/bin\/next|\$NEXT\b|\bnext (build|start|dev)\b/.test(l) && !/^\s*(#|\/\/)/.test(l))
      expect(hits, f).toEqual([])
    }
  })
})
