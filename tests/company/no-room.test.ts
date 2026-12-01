// Slice 3b-4: the team room and AI meetings are gone. Their tables stay (D12: dropped in Slice 5,
// after a backup, once both restore paths skip COPY blocks for missing tables), but no source
// file outside the migrations reads or writes them, and no page or route for them is left.
import { existsSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { read, rel, sourceFiles } from '../ui/source'
import { readSource } from '../source'

const repo = resolve(__dirname, '../..')
const files = sourceFiles('lib', 'app', 'components')
const src = (f: string) => read(f).replace(/\r\n/g, '\n')

describe('no team room, no meetings', () => {
  it('no source file reads or writes team_messages or meetings (the scripts included)', () => {
    const touching = files.filter(f => /from\(\s*['"](team_messages|meetings)['"]\s*\)/.test(src(f))).map(rel)
    expect(touching).toEqual([])
    const scripts = readdirSync(join(repo, 'scripts')).filter(f => /\.(mjs|js|ts)$/.test(f))
      .filter(f => /from\(\s*['"](team_messages|meetings)['"]\s*\)/.test(readSource(join(repo, 'scripts', f))))
    expect(scripts).toEqual([])
  })

  it('no screen still names the team room, a meeting room or your calendar (code comments aside)', () => {
    const shown = (f: string) => src(f).split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')
    const screens = sourceFiles('app', 'components', 'lib/ui').filter(f => /\.(tsx?|json)$/.test(f) && !f.endsWith('route-map.json'))
    const hits = screens.filter(f => /\bteam room\b|\bmeeting room\b|\byour calendar\b/i.test(shown(f))).map(rel)
    expect(hits).toEqual([])
  })

  it('their pages, routes and code are gone', () => {
    for (const p of [
      'app/(dashboard)/room', 'app/(dashboard)/meetings', 'app/api/room', 'app/api/meetings',
      'components/execs/room-client.tsx', 'components/execs/office-client.tsx',
      'lib/engine/execs/team-room.ts', 'lib/engine/execs/office.ts', 'lib/calendar/mac.ts',
    ]) expect(existsSync(join(repo, p)), p).toBe(false)
  })

  it('nothing links to them', () => {
    const linking = files.filter(f => /['"`]\/(room|meetings)(\?|\/|['"`])/.test(src(f))).map(rel)
    expect(linking).toEqual([])
  })
})
