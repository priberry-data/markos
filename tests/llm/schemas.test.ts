import { describe, expect, it } from 'vitest'
import * as S from '@/lib/engine/schemas'
import { toProviderSchema } from '@/lib/llm/schema'

const schemas = Object.entries(S).filter(([name]) => name.endsWith('Schema')) as [string, Parameters<typeof toProviderSchema>[0]][]

describe('agent schemas', () => {
  it('keeps a field named like a keyword (regression: NOVA\'s "format" was deleted)', () => {
    const json = toProviderSchema(S.ContentPlatformSchema) as { properties: { pieces: { items: { properties: Record<string, unknown>; required: string[] } } } }
    const piece = json.properties.pieces.items
    expect(piece.properties.format).toBeDefined()
    for (const field of piece.required) expect(piece.properties[field]).toBeDefined()
  })

  it('covers every agent', () => {
    expect(schemas.map(([n]) => n).sort()).toEqual([
      'AdsSchema', 'ContentPlatformSchema', 'CreativeSchema', 'CustomerDraftSchema', 'CustomerSynthesisSchema',
      'DataFindingsSchema', 'DataPlanSchema', 'DistributionSchema', 'ExecReportSchema', 'GoalsDraftSchema', 'IntakeSchema', 'InvestorSchema',
      'MorningBriefSchema', 'PRSchema', 'ProspectsSchema', 'RecordAnswerSchema',
      'ResearchSchema', 'ReviewNotesSchema', 'RouterSchema', 'SearchSchema', 'StrategySchema', 'TaskResultSchema', 'WeeklyReviewSchema',
      // Small-model mode (Slice 4a-3).
      'ExecReportSmallSchema', 'MorningBriefSmallSchema', 'TaskResultSmallSchema',
      // The scorecard's draft (Slice 6a-5).
      'ScorecardDraftSchema',
      // Support's triage (Slice 6b-1).
      'SupportTriageSchema',
      // Engineering's review of an AI Engineer change (Slice 7b-2).
      'EngineerReviewSchema',
    ].sort())
  })

  it.each(schemas)('%s converts to a provider-safe JSON Schema', (_name, schema) => {
    const json = JSON.stringify(toProviderSchema(schema))
    // Keywords (a key followed by a plain value) are stripped; a field that
    // happens to be *named* "format" (followed by its own schema object) stays.
    for (const banned of [/"\$schema"/, /"format":"/, /"minimum":\d/, /"maxLength":\d/, /"pattern":"/]) {
      expect(json).not.toMatch(banned)
    }
    // Every object is closed, so the model can't invent extra fields.
    const objects = json.match(/"type":"object"/g)?.length ?? 0
    const closed = json.match(/"additionalProperties":false/g)?.length ?? 0
    expect(closed).toBe(objects)
  })
})
