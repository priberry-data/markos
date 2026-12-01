import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { readSource } from '../source'

// A program's arguments can be read by any user of the computer (ps). Keys and the local token
// go to curl and grep through stdin or a file, never as arguments.
const scripts = path.resolve(__dirname, '../../scripts')
const shell = fs.readdirSync(scripts).filter(f => f.endsWith('.sh'))
const SECRET = /\$\{?(1|key|KEY|TOKEN|token|SERVICE_ROLE_KEY|SUPABASE_SERVICE_ROLE_KEY)\}?\b/

describe('secrets never appear in a command line', () => {
  it('curl gets no key or token as a -H argument', () => {
    const hits: string[] = []
    for (const f of shell) {
      for (const line of readSource(path.join(scripts, f)).split('\n')) {
        for (const m of line.matchAll(/-H\s+("[^"]*"|'[^']*')/g)) if (SECRET.test(m[1]) && /curl/.test(line)) hits.push(`${f}: ${line.trim()}`)
      }
    }
    expect(hits).toEqual([])
  })

  it('grep gets no key as a pattern argument', () => {
    const hits: string[] = []
    for (const f of shell) {
      for (const line of readSource(path.join(scripts, f)).split('\n')) {
        for (const m of line.matchAll(/grep\s+-[a-zA-Z]+\s+("[^"]*")/g)) if (/KEY=\$key|\$key\b/.test(m[1])) hits.push(`${f}: ${line.trim()}`)
      }
    }
    expect(hits).toEqual([])
  })
})
