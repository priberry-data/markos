import { generateObject, researchThenShape, type CallContext } from '@/lib/company/llm'
import { CHARTER } from '../charter'
import { scrapeUrl } from '@/lib/api/firecrawl'
import { renderBrief, type Brain } from '../brain'
import { ResearchSchema, type Research } from '../schemas'
import { verifySources } from '../sources'
import type { Source } from '@/lib/llm/types'
import { readPublicPage } from '../execs/public-page'
import { repoDigest } from '../execs/repo-digest'

// REX — market research, grounded in the live web.
//
// The old research agent scraped the product's own URL and then asked the model
// to "research real competitors" from memory. Now REX reads the site, runs live
// Google searches, and every competitor, pain point and community it reports
// either cites a page the search returned or is marked unverified.

const SYSTEM = `${CHARTER}

You are REX, the market research lead on a small marketing team working for a solo founder.
Your job is to find out what is actually true about this product's market — not to sound impressive.
Rules:
- Report what you find. Separate fact from inference.
- Never invent numbers, names, prices, URLs or quotes. If you can't find something, say so.
- Prefer recent, specific sources: pricing pages, forums, reviews, Reddit threads, industry reports.`

export interface ResearchResult {
  research: Research
  sources: Source[]
  removedCitations: number
  siteRead: boolean
}

export async function runResearch(ctx: CallContext, brain: Brain): Promise<ResearchResult> {
  const product = brain.product

  // 1. Read the product's own site. A failure here is noted, not fatal.
  let site = ''
  let siteRead = false
  try {
    const page = await scrapeUrl(product.url)
    site = [page.title, page.description, page.content].filter(Boolean).join('\n').slice(0, 12_000)
    siteRead = site.trim().length > 200
  } catch (err) {
    console.warn(`[REX] could not read ${product.url}:`, (err as Error).message)
  }

  // The web search sees public product facts only, never the founder's private fields.
  const founderBrief = renderBrief(brain, { audience: 'public' })

  // 2. Live web research, then 3. structure it.
  const { data, sources } = await researchThenShape(ctx, {
    system: SYSTEM,
    researchTokens: 8000,
    shapeTokens: 10000,
    researchPrompt: `${founderBrief}

## THE PRODUCT'S OWN WEBSITE (${siteRead ? 'text as read just now' : 'could not be read — rely on search'})
${site || '(unavailable)'}

## YOUR TASK
Use Google Search to research this product's market${product.target_geography ? ` with a focus on ${product.target_geography}` : ''}. Find:
1. Direct and indirect competitors: what each offers, how they position themselves, and their pricing (from their pricing pages where possible).
2. The market: category, size or growth only if a credible source states it, and notable trends.
3. What the target audience complains about or struggles with — look in Reddit threads, forums, reviews, Quora and social posts. Capture the exact words people use.
4. Where this audience gathers online: specific subreddits, communities, groups, newsletters, podcasts and events — with links.
5. Questions people actually ask about this problem (forum threads, "people also ask").
6. Anything written about this product itself (reviews, mentions).
7. Gaps: what competitors don't do or do badly.

Write detailed research notes organised under those headings. Be specific: names, links, prices, quotes. Where you couldn't find something, say so plainly.`,
    shapeInstructions: `Turn the research notes below into the required structure for "${product.name}".
- Use ONLY what the notes and the product's own website say. Do not add knowledge from memory.
- product.* comes from the product's own website text where available.
- For every item with a "source" field, copy the URL of the source that supports it from the SOURCES list, or null.
- Anything you could not confirm goes in "unknowns" — never fill a gap with a guess.
- Include every competitor, community and question the notes mention (up to ~10 each).

PRODUCT WEBSITE TEXT:
${site.slice(0, 6000) || '(unavailable)'}`,
    schema: ResearchSchema,
  })

  // 4. Keep only citations the search really returned (or the product's own site).
  const verified = verifySources(data, [...sources, { title: `${product.name} website`, url: product.url }])
  return {
    research: verified.data,
    sources,
    removedCitations: verified.removed.length,
    siteRead,
  }
}

/** What a dossier made without a web search says beside every claim (FINAL A7, Slice 4a-6). */
export const NOT_CONFIRMED = 'not confirmed from a source'
/** The research step's detail, and the strategy card's line, when no web search ran. */
export const NO_SEARCH_DETAIL = 'Made without a web search: market claims aren’t confirmed from a source'

/**
 * The marketing plan's research without a web search (FINAL A7): one call, over what this computer
 * already has: the founder's brief and confirmed intake answers, the site text this computer
 * fetched itself, and the repo digest MarkOS read by code (secret files left out). No grounded call
 * and no file paths: the call has no tools and no way out, so holding the site text and the private
 * digest together is allowed (FINAL §5). Sources are empty and the dossier is marked unconfirmed.
 */
export async function runResearchNoSearch(ctx: CallContext, brain: Brain): Promise<ResearchResult> {
  const product = brain.product
  const site = product.url ? ((await readPublicPage(product.url)) ?? '').slice(0, 12_000) : ''
  const siteRead = site.trim().length > 200
  const repos = (product as typeof product & { repo_paths?: string[] | null }).repo_paths ?? []
  const digest = repos.length ? (await repoDigest(repos)).slice(0, 24_000) : ''
  const { data } = await generateObject(ctx, {
    system: SYSTEM,
    purpose: 'research without search',
    maxOutputTokens: 10_000,
    prompt: `${renderBrief(brain, { audience: 'files' })}

## THE PRODUCT'S OWN WEBSITE (${siteRead ? 'text this computer read just now' : 'could not be read'})
${site || '(unavailable)'}
${digest ? `\n## THE PRODUCT'S OWN FILES (read by MarkOS; secret files left out)\n${digest}\n` : ''}
## YOUR TASK
There is no web search for this plan. Using ONLY the brief, the website text and the files above (and no knowledge from memory about named companies, prices or numbers), fill the research structure for "${product.name}":
- product.* from the website text and the files.
- market, competitors, audience and questions: only what the material above says or what follows plainly from it; name a competitor only if the material names it.
- Every "source" field is null: nothing here was confirmed from a source.
- Everything you would need a web search to confirm goes in "unknowns".`,
    schema: ResearchSchema,
  })
  // No citation survives: there were no sources to cite.
  const verified = verifySources(data, [])
  return { research: { ...verified.data, unconfirmed: true }, sources: [], removedCitations: verified.removed.length, siteRead }
}
