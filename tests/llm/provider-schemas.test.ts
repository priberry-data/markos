import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import * as schemas from '@/lib/engine/schemas'
import { toProviderSchema } from '@/lib/llm/schema'

// The per-provider schema check (Slice 4a-3, F5: kept to the flat schemas that exist today). Every
// schema passed to generateObject renders with no oneOf and no $ref, every nullable field as an
// anyOf with null, and the exact JSON sent is snapshotted: a zod upgrade that changes it fails here.
const all = Object.entries(schemas).filter(([name, v]) => name.endsWith('Schema') && v instanceof z.ZodType) as Array<[string, z.ZodType]>

function walk(node: unknown, visit: (n: Record<string, unknown>) => void) {
  if (Array.isArray(node)) { node.forEach(n => walk(n, visit)); return }
  if (!node || typeof node !== 'object') return
  visit(node as Record<string, unknown>)
  for (const v of Object.values(node)) walk(v, visit)
}

describe('every schema sent to an AI', () => {
  it('covers the 26 shapes (6a-5: the scorecard draft; 6b-1: Support\'s triage; 7b-2: Engineering\'s review) and the 3 small ones', () => {
    expect(all.length).toBe(29)
    for (const n of ['TaskResultSmallSchema', 'ExecReportSmallSchema', 'MorningBriefSmallSchema']) expect(all.map(([k]) => k)).toContain(n)
  })

  for (const [name, schema] of all) {
    it(`${name}: no oneOf, no $ref, nullable with an explicit null, unchanged`, () => {
      const json = toProviderSchema(schema)
      const text = JSON.stringify(json)
      expect(text).not.toContain('"oneOf"')
      expect(text).not.toContain('"$ref"')
      walk(json, n => {
        // zod renders a nullable primitive as a two-entry type list with null (what both providers
        // accept today), and a nullable object or enum as anyOf with a null branch.
        if (Array.isArray(n.type)) {
          expect(n.type, name).toHaveLength(2)
          expect(n.type, name).toContain('null')
        }
        if (Array.isArray(n.anyOf)) {
          // Every anyOf here is a nullable field: exactly one branch is null.
          expect((n.anyOf as Array<{ type?: string }>).filter(b => b.type === 'null')).toHaveLength(1)
        }
      })
      expect(json).toMatchSnapshot()
    })
  }
})
