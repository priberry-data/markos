// Claude Code gets the system prompt and the JSON schema on its command line, and Windows caps a
// command line at 32,767 characters (FINAL §5, Slice 4a-3). Like the router's
// (router-prompt-size.test.ts), the task deliver call, the exec report and the brief keep their
// system prompt plus schema under 24,000 characters with all 14 seats (5a-2: the Checker; 6b-1: Support) and 10 products.
import { describe, expect, it } from 'vitest'
import { listSeats } from '@/lib/company/seats'
import { renderPortfolio } from '@/lib/engine/execs/context'
import { systemFor } from '@/lib/engine/execs/roster'
import { CHARTER } from '@/lib/engine/charter'
import { skillsPrompt } from '@/lib/engine/execs/skills'
import { CHIEF_OF_STAFF_RULES } from '@/lib/engine/execs/roster'
import { EXEC_KEYS, ExecReportSchema, ExecReportSmallSchema, MorningBriefSchema, MorningBriefSmallSchema, TaskResultSchema, TaskResultSmallSchema } from '@/lib/engine/schemas'
import { toProviderSchema } from '@/lib/llm/schema'

const LIMIT = 24_000
const size = (system: string, schema: Parameters<typeof toProviderSchema>[0]) => system.length + JSON.stringify(toProviderSchema(schema)).length
const products = renderPortfolio(Array.from({ length: 10 }, (_, i) => ({
  id: `p${i}`, name: `Example Product ${i}`, url: `https://example${i}.test`, parent_id: null, repo_paths: [],
  description: 'A one-line description the founder wrote about what this product does and for whom, kept short. '.repeat(2),
  intake_status: 'done', night_enabled: true, last_deep_night: null,
})) as Parameters<typeof renderPortfolio>[0])

describe('every night call fits a Windows command line', () => {
  it('has all 14 seats to test against', async () => {
    expect(await listSeats()).toHaveLength(14)
  })

  it('a task’s deliver call and an exec report, for every seat, in full and small shapes', () => {
    for (const exec of EXEC_KEYS) {
      for (const schema of [TaskResultSchema, TaskResultSmallSchema, ExecReportSchema, ExecReportSmallSchema]) {
        expect(size(systemFor(exec), schema) + products.length, exec).toBeLessThan(LIMIT)
      }
    }
  })

  it('the morning brief, in full and small shapes', () => {
    const system = `${CHARTER}\n\nYou are the founder's Chief of Staff writing the morning brief.\n${skillsPrompt('chief_of_staff')}\n${CHIEF_OF_STAFF_RULES}`
    for (const schema of [MorningBriefSchema, MorningBriefSmallSchema]) expect(size(system, schema) + products.length).toBeLessThan(LIMIT)
  })
})
