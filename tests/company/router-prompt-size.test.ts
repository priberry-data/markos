// Claude Code gets the system prompt and the JSON schema on its command line, and Windows caps a
// command line at 32,767 characters (FINAL §5). The router's system prompt, its schema and the
// products block stay under 24,000 with 12 seats and 10 products, leaving room for the ask.
import { describe, expect, it } from 'vitest'
import { routerSystem } from '@/lib/company/router'
import { toRegistry } from '@/lib/company/registry'
import { listSeats } from '@/lib/company/seats'
import { renderPortfolio } from '@/lib/engine/execs/context'
import { RouterSchema } from '@/lib/engine/schemas'
import { toProviderSchema } from '@/lib/llm/schema'

const LIMIT = 24_000

describe('the router prompt fits a Windows command line', () => {
  it('system prompt + schema + 10 products stay under 24,000 characters with all 14 seats', async () => {
    const seats = await listSeats()
    expect(seats).toHaveLength(14)
    const reg = toRegistry(seats)
    const system = routerSystem(reg, seats.map(s => s.key).filter(k => k !== 'chief_of_staff'))
    const schema = JSON.stringify(toProviderSchema(RouterSchema))
    const products = renderPortfolio(Array.from({ length: 10 }, (_, i) => ({
      id: `p${i}`, name: `Example Product ${i}`, url: `https://example${i}.test`, parent_id: null, repo_paths: [],
      description: 'A one-line description the founder wrote about what this product does and for whom, kept short. '.repeat(2),
      intake_status: 'done', night_enabled: true, last_deep_night: null,
    })) as Parameters<typeof renderPortfolio>[0])
    const total = system.length + schema.length + products.length
    expect(total).toBeLessThan(LIMIT)
  })
})
