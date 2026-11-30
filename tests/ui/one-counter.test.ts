// One counter: everything waiting for you is counted once, from one list. The nav badge and
// Today's heading show the same number; there's no bell with a count of its own.
import { describe, expect, it } from 'vitest'
import { read, rel, sourceFiles } from './source'

const files = sourceFiles('app', 'components', 'lib/ui')

describe('one counter', () => {
  it('nothing on screen counts with pendingCounts()', () => {
    const hits = sourceFiles('app', 'components').filter(f => /\bpendingCounts\b/.test(read(f))).map(rel)
    expect(hits).toEqual([])
  })

  it('only lib/ui/needs-you.ts calls inboxItems()', () => {
    const hits = files.filter(f => /\binboxItems\(/.test(read(f))).map(rel)
    expect(hits).toEqual(['lib/ui/needs-you.ts'])
  })

  it('Needs you reads no second list of what you did (needs_you_marks): each item keeps its own state', () => {
    expect(read(files.find(f => rel(f) === 'lib/ui/needs-you.ts')!)).not.toMatch(/needs_you_marks/)
    const hits = sourceFiles('lib', 'app', 'components').filter(f => /from\(\s*['"]needs_you_marks['"]/.test(read(f))).map(rel)
    expect(hits).toEqual([])
  })

  it('there is no notification bell', () => {
    const hits = sourceFiles('app', 'components').filter(f => /NotificationBell|notification-bell/.test(read(f))).map(rel)
    expect(hits).toEqual([])
  })

  it('the nav badge and Today’s heading both use needsYouCount()', () => {
    const layout = read(files.find(f => rel(f) === 'app/(dashboard)/layout.tsx')!)
    const today = read(files.find(f => rel(f) === 'lib/ui/today.ts')!)
    expect(layout).toMatch(/needsYouCount\(items\)/)
    expect(today).toMatch(/needsYouCount\(items\)/)
  })
})
