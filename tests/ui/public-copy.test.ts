import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// The README, the site and the changelog say only what the code does (Slice 3b-4/3b-5): the
// team room, the meeting room and the COO are gone, so the README and the site don't name them,
// and the changelog's Unreleased section names them only to say they are gone or retired. Read
// with Windows line endings turned into plain ones, so a checkout on any system reads the same.

const read = (f: string) => readFileSync(join(process.cwd(), f), 'utf8').replace(/\r\n?/g, '\n')
const GONE = [/\bCOO\b/, /\bteam room\b/i, /\bmeeting room\b/i, /\bthe room\b/i]

/** The changelog's Unreleased section, up to the next release heading. */
function unreleased(): string {
  const text = read('CHANGELOG.md')
  const start = text.indexOf('## Unreleased')
  const end = text.indexOf('\n## ', start + 1)
  return text.slice(start, end < 0 ? undefined : end)
}

describe('the public copy', () => {
  for (const f of ['README.md', 'site/index.html']) {
    it(`${f} names no COO, team room or meeting room`, () => {
      const text = read(f)
      for (const re of GONE) expect(text).not.toMatch(re)
    })
  }

  it('the changelog\'s Unreleased section names them only to say they are gone or retired', () => {
    const section = unreleased()
    expect(section.length).toBeGreaterThan(500)
    const bullets = section.split('\n- ')
    for (const b of bullets.filter(x => GONE.some(re => re.test(x)))) expect(b).toMatch(/\b(Gone|retired)\b/)
    // And it says what 3b changed.
    for (const line of [/Myra is now your Chief of Staff/, /Gap cards/, /Waiting over a day/, /after 30\s+days/, /delete the "MarkOS" calendar/]) expect(section).toMatch(line)
  })

  it('says the Customer team reports to the Chief of Staff', () => {
    expect(read('README.md')).toMatch(/Customer team\**\s+\(reports to the Chief of Staff\)/)
    expect(unreleased()).toMatch(/The Customer team reports to the Chief of Staff/)
  })

  it('says a card for each part no one can do, never "one card"', () => {
    for (const f of ['README.md', 'site/index.html', 'app/(dashboard)/team/more/page.tsx']) expect(read(f), f).not.toMatch(/\bone card\b/i)
    expect(unreleased()).not.toMatch(/\bone card\b/i)
  })
})
