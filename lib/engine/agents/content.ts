import { generateObject, type CallContext } from '@/lib/company/llm'
import { CapReached } from '@/lib/company/call'
import { CHARTER } from '../charter'
import { skillsPrompt } from '../execs/skills'
import { renderBrief, type Brain } from '../brain'
import { ContentPlatformSchema, type ContentPlatform, type Platform } from '../schemas'
import { saveOutput } from '../store'
import { findPlaceholder } from '../sources'
import { insertRows, PIECES_PER_PLATFORM, platformsFromStrategy, slotDate, supersedeUntouched } from './common'
import { now as clockNow } from '@/lib/utils/clock'
import { db } from '@/lib/db'

// NOVA — the content calendar.
//
// One call per platform, in parallel. The old agent tried to write ~77 posts
// across six platforms in one reply (~25k tokens) against a 16k limit, so it
// was cut off every time and paid for twice. Each piece now has a real date,
// and is written from the approved strategy's voice rules, pains and proof.

const SYSTEM = `${CHARTER}

You are NOVA, the content lead on a small marketing team working for a solo founder.
You write posts the founder can publish as-is.
Rules:
- Write in the brand voice from the strategy. Follow its do's and don'ts and every house rule.
- Use the audience's own words and real pains from the research. Only state product facts the research supports.
- Every piece must be complete and ready to post — no placeholders like [Name] or [link], no "insert X here".
- Vary hooks and formats. No two pieces should open the same way.
- Tie every piece to the strategy's pillars, hero move or current plan phase.`

const PLATFORM_GUIDE: Record<Platform, string> = {
  linkedin: 'LinkedIn: 120–250 words, strong first line, short paragraphs, 0–3 hashtags, one clear CTA.',
  twitter: 'X/Twitter: single posts under 270 characters, or a short thread written as numbered lines in one body. 0–2 hashtags.',
  instagram: 'Instagram: caption 60–150 words plus a visual idea for each; 5–10 relevant hashtags.',
  reddit: 'Reddit: genuinely useful posts that fit community norms — no sales pitch; mention the product only if natural, once.',
  blog: 'Blog: full articles, 700–1200 words, with a title, intro, H2 sections and a conclusion, written in the body.',
  email: 'Email newsletter: subject line as the title, 150–300 word body, one CTA.',
}

export async function runContent(
  ctx: CallContext,
  brain: Brain,
  opts: { runId: string | null; startDate?: Date; platforms?: Platform[] },
): Promise<{ outputId: string; pieces: number; platforms: Platform[]; placeholders: number; failures: string[] }> {
  const platforms = opts.platforms ?? platformsFromStrategy(brain.strategy)
  const brief = renderBrief(brain)
  const phase = brain.strategy?.plan[0]

  const results = await Promise.allSettled(platforms.map(platform =>
    generateObject(ctx, {
      system: `${SYSTEM}\n\n${skillsPrompt('content')}`,
      schema: ContentPlatformSchema,
      maxOutputTokens: platform === 'blog' ? 12000 : 7000,
      purpose: `content:${platform}`,
      prompt: `${brief}

## YOUR TASK
Write the next 30 days of ${platform} content for ${brain.product.name}.
- ${PLATFORM_GUIDE[platform]}
- Write exactly ${PIECES_PER_PLATFORM[platform]} pieces, spread across days 1–30 (no two on the same day).
- Suggest a posting time for each (local time, HH:MM) that suits this audience.
- Lead with the hero move${phase ? ` and the first phase of the plan ("${phase.theme}")` : ''}.
- Set "platform" to "${platform}".`,
    }).then(r => r.data)
  ))

  const calendars: ContentPlatform[] = []
  const failures: string[] = []
  results.forEach((r, i) => {
    if (r.status === 'fulfilled') calendars.push({ ...r.value, platform: platforms[i] })
    else failures.push(`${platforms[i]}: ${(r.reason as Error)?.message ?? r.reason}`)
  })
  // Every platform refused by Marketing's nightly limit (5b review): the run stops as that limit,
  // so the night's step reads skipped with its line and the product keeps its place. When some
  // platforms were written, they are kept and the others are named in the run's notes.
  if (calendars.length === 0) throw nothingWritten(platforms, results)

  // Platforms due but not written (6a-1): the pass isn't done until they are, and the next night
  // writes only these (lib/engine/execs/night.ts marketingPass, missingPlatforms).
  const missing = platforms.filter(pl => !calendars.some(c => c.platform === pl))
  const persisted = await persistContent(brain, { calendars, failed_platforms: failures, missing_platforms: missing }, opts.runId, opts.startDate)
  if (failures.length) console.warn('[NOVA] some platforms failed:', failures)
  return { ...persisted, platforms: calendars.map(c => c.platform), failures }
}

/**
 * The error a content pass that wrote nothing ends with (V3, 6a-1). The limit is thrown only when
 * EVERY refusal was the seat's limit. A real failure mixed with limit refusals fails as that real
 * failure, so the night logs it failed and the seat breaker counts it. Its message names the real
 * failures in their own words and the limit ones without the limit's line, so isLimitText never
 * reads it back as the limit.
 */
export function nothingWritten(platforms: Platform[], results: PromiseSettledResult<unknown>[]): Error {
  const rejected = results.flatMap((r, i) => r.status === 'rejected' ? [{ platform: platforms[i], reason: r.reason as unknown }] : [])
  const atLimit = (reason: unknown) => reason instanceof CapReached && reason.scope === 'seat'
  if (rejected.length > 0 && rejected.every(r => atLimit(r.reason))) return rejected[0].reason as CapReached
  const real = rejected.filter(r => !atLimit(r.reason)).map(r => `${r.platform}: ${(r.reason as Error)?.message ?? r.reason}`)
  const stopped = rejected.filter(r => atLimit(r.reason)).map(r => r.platform)
  return new Error(`NOVA could not write any content. ${real.join('; ')}${stopped.length ? ` (${stopped.join(', ')} stopped at the team member's nightly limit)` : ''}`)
}

export interface ContentOutput {
  calendars: ContentPlatform[]
  failed_platforms: string[]
  /** Platforms that were due and not written (6a-1). Absent on outputs from before 6a: none. */
  missing_platforms?: Platform[]
}

/**
 * What a Checker revision may not change (6a review): which platforms were written, failed or
 * left missing is code's record of the pass, never the model's. The revision keeps only the
 * platforms the pass wrote, and the failed and missing lists are copied from the output it revised.
 */
export function keepPassLists(revised: ContentOutput, previous: ContentOutput): ContentOutput {
  const written = new Set(previous.calendars.map(c => c.platform))
  const calendars = revised.calendars.filter(c => written.has(c.platform))
  // A platform the pass wrote and the revision dropped is due again (6a verifier, W1): it joins the
  // missing list, so the next night writes it instead of losing it.
  const kept = new Set(calendars.map(c => c.platform))
  const dropped = [...written].filter(pl => !kept.has(pl))
  const missing = [...(previous.missing_platforms ?? [])]
  for (const pl of dropped) if (!missing.includes(pl)) missing.push(pl)
  return {
    ...revised,
    calendars,
    failed_platforms: [...previous.failed_platforms],
    missing_platforms: missing,
  }
}

/** The platforms the latest calendar left unwritten (6a-1): the next night writes only these. */
export async function missingPlatforms(productId: string): Promise<Platform[]> {
  const { data, error } = await db().from('agent_outputs').select('content_json').eq('product_id', productId).eq('agent_name', 'content')
    .order('version', { ascending: false }).limit(1).maybeSingle()
  if (error) throw new Error(`Could not read the latest calendar: ${error.message}`)
  const list = (data?.content_json as ContentOutput | null)?.missing_platforms
  return Array.isArray(list) ? list.filter((p): p is Platform => typeof p === 'string') : []
}

/** Save a calendar as the current version: retire untouched drafts, insert dated pieces. */
export async function persistContent(brain: Brain, content: ContentOutput, runId: string | null, startDate?: Date) {
  const saved = await saveOutput({
    runId, productId: brain.product.id, agent: 'content', outputType: 'content_calendar', content: { ...content, missing_platforms: content.missing_platforms ?? [] },
  })
  await supersedeUntouched('content_items', brain.product.id, content.calendars.map(c => c.platform))
  const start = startDate ?? clockNow()
  let placeholders = 0
  const rows = content.calendars.flatMap(cal => cal.pieces.map(p => {
    if (findPlaceholder(p.body) || findPlaceholder(p.title)) placeholders++
    return {
      product_id: brain.product.id,
      platform: cal.platform,
      content_type: p.format,
      title: p.title,
      hook: p.hook,
      body: p.body,
      hashtags: p.hashtags,
      cta: p.cta,
      goal: p.goal,
      visual_idea: p.visual_idea,
      media_urls: [],
      scheduled_at: slotDate(start, p.day, p.time).toISOString(),
      status: 'draft',
      output_id: saved.id,
    }
  }))
  await insertRows('content_items', rows, 'content pieces')
  return { outputId: saved.id, pieces: rows.length, placeholders }
}
