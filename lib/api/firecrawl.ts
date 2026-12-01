interface ScrapeResult {
  title: string
  description: string
  content: string
  url: string
  ogImage?: string
}

/**
 * How REX reads a product's own site, in order:
 *   1. Firecrawl, when FIRECRAWL_API_KEY is set (the URL goes to Firecrawl).
 *   2. r.jina.ai, a third-party page reader, ONLY when the founder opts in with
 *      MARKOS_JINA_READER=1, after Firecrawl is missing or fails. Off by default, so the
 *      URL is not handed to a service the founder didn't choose.
 *      MARKOS_DISABLE_JINA_FALLBACK=1 (the old switch) still turns it off, even with the opt-in.
 *   3. Otherwise, and always while Keep everything on this computer is on (lib/company/privacy.ts),
 *      this computer fetches the page itself, the way QA's nightly page checks
 *      already do (lib/engine/execs/qa.ts), and keeps its text.
 */
export function jinaReaderAllowed(env: Record<string, string | undefined> = process.env): boolean {
  if (env.MARKOS_DISABLE_JINA_FALLBACK === '1') return false
  return env.MARKOS_JINA_READER === '1'
}

/** What Settings says about page reading. Never the key itself. */
export function pageReader(env: Record<string, string | undefined> = process.env): { firecrawl: boolean; jina: boolean } {
  return { firecrawl: Boolean(env.FIRECRAWL_API_KEY), jina: jinaReaderAllowed(env) }
}

export async function scrapeUrl(url: string): Promise<ScrapeResult> {
  // Keep everything on this computer: no page reader on another company's servers, only this
  // computer's own fetch (Slice 4a-1).
  const { keepEverythingLocal } = await import('@/lib/company/privacy')
  if (keepEverythingLocal()) return scrapeDirectly(url)
  const apiKey = process.env.FIRECRAWL_API_KEY
  if (apiKey) {
    const viaFirecrawl = await scrapeWithFirecrawl(url, apiKey).catch(() => null)
    if (viaFirecrawl) return viaFirecrawl
  }
  if (jinaReaderAllowed()) {
    const viaJina = await scrapeWithJina(url).catch(() => null)
    if (viaJina) return viaJina
  }
  return scrapeDirectly(url)
}

async function scrapeWithFirecrawl(url: string, apiKey: string): Promise<ScrapeResult | null> {
  const res = await fetch('https://api.firecrawl.dev/v1/scrape', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      url,
      formats: ['markdown'],
      onlyMainContent: true,
    }),
    signal: AbortSignal.timeout(30_000),
  })
  if (!res.ok) return null
  const data = await res.json()
  return {
    title: data.data?.metadata?.title ?? '',
    description: data.data?.metadata?.description ?? '',
    content: data.data?.markdown ?? '',
    url,
    ogImage: data.data?.metadata?.ogImage,
  }
}

async function scrapeWithJina(url: string): Promise<ScrapeResult | null> {
  const res = await fetch(`https://r.jina.ai/${url}`, {
    headers: { Accept: 'text/plain' },
    signal: AbortSignal.timeout(30_000),
  })
  if (!res.ok) return null
  const content = await res.text()
  return { title: '', description: '', content: content.slice(0, 10000), url }
}

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36 MarkOS'

const decode = (s: string) => s
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"').replace(/&#39;|&#x27;|&apos;/g, "'")
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))

/** The visible text of an HTML page: no scripts, styles or tags. Exported for tests. */
export function htmlToText(html: string): { title: string; description: string; content: string } {
  const title = decode(html.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1] ?? '').trim()
  const description = decode(
    html.match(/<meta[^>]+name=["']description["'][^>]*content=["']([^"']*)["']/i)?.[1]
      ?? html.match(/<meta[^>]+content=["']([^"']*)["'][^>]*name=["']description["']/i)?.[1]
      ?? '',
  ).trim()
  const content = decode(
    html
      .replace(/<(script|style|noscript|svg|template)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<\/(p|div|section|article|li|h[1-6]|br|tr|header|footer|main)>/gi, '\n')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/[ \t\f\v\r]+/g, ' ')
    .replace(/ *\n[\n ]*/g, '\n')
    .trim()
  return { title, description, content }
}

async function scrapeDirectly(url: string): Promise<ScrapeResult> {
  let parsed: URL
  try { parsed = new URL(url) } catch { throw new Error(`Cannot read ${url}: not a web address.`) }
  if (!/^https?:$/.test(parsed.protocol)) throw new Error(`Cannot read ${url}: only http and https pages are read.`)
  const res = await fetch(parsed, {
    headers: { 'user-agent': UA, accept: 'text/html' },
    redirect: 'follow',
    signal: AbortSignal.timeout(15_000),
  })
  if (!res.ok) throw new Error(`Failed to read ${url}: HTTP ${res.status}`)
  const html = (await res.text()).slice(0, 1_000_000)
  const { title, description, content } = htmlToText(html)
  return { title, description, content: content.slice(0, 10000), url }
}
