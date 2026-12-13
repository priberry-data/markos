import { readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { db } from '@/lib/db'
import { createTasks, originOf } from '@/lib/engine/execs/tasks'
import { readSource } from '../source'
import { repoRel } from '../repo-rel'

// Founder authority comes only from the founder's click: a directive they typed.
let productId = ''
let directiveId = ''

beforeAll(async () => {
  const { data, error } = await db().from('products').insert({ name: 'TEST: authority', url: 'https://authority.example.test' }).select('id').single()
  if (error) throw error
  productId = data.id
  const { data: d, error: e2 } = await db().from('directives').insert({ text: 'TEST: authority directive', origin: 'founder' }).select('id').single()
  if (e2) throw e2
  directiveId = d.id
})

afterAll(async () => {
  await db().from('tasks').delete().eq('product_id', productId)
  await db().from('directives').delete().eq('id', directiveId)
  await db().from('products').delete().eq('id', productId)
})

describe('founder authority only from clicks', () => {
  it('no source file stamps a task as the founder’s', () => {
    const repo = resolve(__dirname, '../..')
    const hits: string[] = []
    const walk = (d: string) => readdirSync(d).forEach(f => {
      const p = join(d, f)
      if (statSync(p).isDirectory()) return walk(p)
      if (/\.tsx?$/.test(f) && /createTasks\([^)]*origin:\s*'founder'/.test(readSource(p))) hits.push(repoRel(repo, p))
    })
    walk(join(repo, 'lib')); walk(join(repo, 'app'))
    expect(hits).toEqual([])
  })

  it('a task needs an origin, and only a directive makes it the founder’s', () => {
    expect(originOf({ directiveId: 'x' })).toBe('founder')
    expect(originOf({ origin: 'cto' })).toBe('cto')
    expect(() => originOf({})).toThrow()
    expect(() => originOf({ origin: 'founder' })).toThrow()
  })

  it('the database refuses a founder task with no directive, and has no default', async () => {
    const forged = await db().from('tasks').insert({ exec: 'cto', product_id: productId, task: 'TEST: forged', origin: 'founder' })
    expect(forged.error).toBeTruthy()
    const missing = await db().from('tasks').insert({ exec: 'cto', product_id: productId, task: 'TEST: no origin' })
    expect(missing.error).toBeTruthy()
    const [id] = await createTasks([{ exec: 'cto', productId, task: 'TEST: typed by the founder', directiveId }])
    const { data } = await db().from('tasks').select('origin').eq('id', id).single()
    expect(data!.origin).toBe('founder')
  })
})

describe('the AI Engineer’s sources are founder clicks only (Slice 7b-2, D93)', () => {
  it('every lib/engineer/sources.ts export is called only from app/api/engineer/start/route.ts', () => {
    const repo = resolve(__dirname, '../..')
    const sources = readSource(join(repo, 'lib', 'engineer', 'sources.ts'))
    const names = [...sources.matchAll(/^export (?:async )?function (\w+)/gm)].map(m => m[1])
    expect(names.sort()).toEqual(['fromAsk', 'fromGap', 'fromIssue', 'fromSuggestion'])
    // Its other exports are words and a type, never something to call.
    expect([...sources.matchAll(/^export (?:const|let|var|class) (\w+)/gm)].map(m => m[1]).every(n => /^[A-Z_]+$/.test(n))).toBe(true)
    const calls: Record<string, string[]> = {}
    const walk = (d: string) => readdirSync(d).forEach(f => {
      const p = join(d, f)
      if (statSync(p).isDirectory()) return walk(p)
      if (!/\.(ts|tsx|mjs|js)$/.test(f)) return
      const rel = repoRel(repo, p)
      if (rel === 'lib/engineer/sources.ts') return
      const src = readSource(p)
      for (const n of names) if (new RegExp(`\\b${n}\\s*\\(`).test(src)) (calls[rel] ??= []).push(n)
    })
    for (const d of ['lib', 'app', 'components', 'scripts']) walk(join(repo, d))
    expect(calls).toEqual({ 'app/api/engineer/start/route.ts': ['fromAsk', 'fromGap', 'fromIssue', 'fromSuggestion'] })
  })
})
