import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { systemFor } from '@/lib/engine/execs/roster'
import { ROLES } from '@/lib/engine/execs/roles'
import { CHARTER } from '@/lib/engine/charter'
import { EXEC_KEYS } from '@/lib/engine/schemas'

describe('who’s the boss', () => {
  it('every exec’s instructions start with the chain of command', () => {
    for (const e of EXEC_KEYS) expect(systemFor(e).startsWith(CHARTER), e).toBe(true)
  })

  it('no agent prompt in the engine is written without it', () => {
    // Any file that gives a model a system prompt must carry the charter
    // (directly, or through systemFor).
    const root = resolve(__dirname, '../../lib/engine')
    const files: string[] = []
    const walk = (d: string) => readdirSync(d).forEach(f => { const p = join(d, f); statSync(p).isDirectory() ? walk(p) : p.endsWith('.ts') && files.push(p) })
    walk(root)
    const offenders = files.filter(f => {
      const src = readFileSync(f, 'utf8')
      // A prompt is `system:` followed by text or a constant — not an object like `system: { … }`.
      return /^\s*system:\s*[^{\s]/m.test(src) && !/CHARTER|systemFor\(/.test(src)
    })
    expect(offenders).toEqual([])
  })
})

describe('roles', () => {
  it('every seat has a written role, a boss and duties', () => {
    for (const key of ['founder', 'chief_of_staff', 'ea', ...EXEC_KEYS]) {
      const r = ROLES.find(x => x.key === key)
      expect(r, key).toBeTruthy()
      expect(r!.duties.length, key).toBeGreaterThan(0)
      expect(r!.reportsTo, key).toBeTruthy()
    }
    expect(ROLES.find(r => r.key === 'qa')!.reportsTo).toBe('CTO')
    expect(ROLES.find(r => r.key === 'cx')!.reportsTo).toBe('COO')
    expect(ROLES.find(r => r.key === 'ea')!.name).toBe('Myra')
  })
})

import { CAPABILITIES } from '@/lib/engine/execs/roles'
import { EXECS } from '@/lib/engine/execs/roster'
import { db } from '@/lib/db'

describe('capabilities match the code', () => {
  it('every agent that searches the web or reads repos says so, and nothing claims a tool it lacks', () => {
    for (const k of EXEC_KEYS) {
      const tools = CAPABILITIES[k].tools.join(' ').toLowerCase()
      expect(tools.includes('web'), `${k} web`).toBe(EXECS[k].web)
      expect(/\brepos?\b/.test(tools), `${k} repo`).toBe(EXECS[k].repo)
    }
  })

  it('the seats table says the same: web and files as the code runs them (Slice 3a-3)', async () => {
    const { data } = await db().from('seats').select('key, capabilities')
    const caps = new Map((data ?? []).map(s => [s.key as string, s.capabilities as string[]]))
    for (const k of EXEC_KEYS) {
      expect(caps.get(k)?.includes('web'), `${k} web`).toBe(EXECS[k].web)
      expect(caps.get(k)?.includes('files'), `${k} files`).toBe(EXECS[k].repo)
    }
    expect(caps.get('data')).toContain('sql')
    expect(caps.get('chief_of_staff')).toEqual(['records'])
  })
})

import { isMeetingRequest } from '@/lib/engine/execs/tasks'

describe('Myra only books meetings', () => {
  it('tells a meeting from other work', () => {
    expect(isMeetingRequest('Set up time with the CFO about pricing')).toBe(true)
    expect(isMeetingRequest('Book a call with Sales on Friday')).toBe(true)
    expect(isMeetingRequest('CFO ke saath baithak rakho')).toBe(true)
    expect(isMeetingRequest('Export the current task list and approvals queue')).toBe(false)
  })
})
