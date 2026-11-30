// Slice 3b-4: one router. Routers 3-6 (the team room's responder pick and @mentions, the
// meetings' attendee pick, the Myra gate) are gone; routeAsk in lib/company/router.ts is the
// only code that asks an AI where work goes.
import { describe, expect, it } from 'vitest'
import { read, rel, sourceFiles } from '../ui/source'

const files = sourceFiles('lib', 'app', 'components')
const src = (f: string) => read(f).replace(/\r\n/g, '\n')

describe('one router', () => {
  it("only lib/company/router.ts makes a call with purpose 'route'", () => {
    const routing = files.filter(f => /generateObject(<[^>]*>)?\(/.test(src(f)) && /purpose:\s*['"]route['"]/.test(src(f))).map(rel)
    expect(routing).toEqual(['lib/company/router.ts'])
  })

  it('none of the old routers or previews is left', () => {
    const gone = ['previewRoute', 'previewDirective', 'mentions(', 'RoomResponders', 'MeetingRequest', 'isMeetingRequest', 'founderSays']
    const found = files.flatMap(f => gone.filter(g => src(f).includes(g)).map(g => `${rel(f)}: ${g}`))
    expect(found).toEqual([])
  })
})
