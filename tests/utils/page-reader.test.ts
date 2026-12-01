import { afterEach, describe, expect, it, vi } from 'vitest'
import { htmlToText, jinaReaderAllowed, pageReader, scrapeUrl } from '@/lib/api/firecrawl'

// REX reads a product's own site. The third-party reader r.jina.ai is used only when the founder
// opts in (MARKOS_JINA_READER=1); otherwise this computer fetches the page itself. The fetch stub
// answers only the hosts it knows and passes everything else to the real fetch (CLAUDE.md).
const SITE = 'https://site.example.test/'
const PAGE = '<html><head><title>Acme &amp; Co</title><meta name="description" content="Proof of skill"><script>var secret=1</script><style>p{}</style></head><body><h1>Hello</h1><p>Turns real work into proof.</p></body></html>'
const realFetch = globalThis.fetch
const saved = { key: process.env.FIRECRAWL_API_KEY, jina: process.env.MARKOS_JINA_READER, off: process.env.MARKOS_DISABLE_JINA_FALLBACK }

function stub(opts: { firecrawl?: number } = {}) {
  const hosts: string[] = []
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const u = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
    if (u.host === 'r.jina.ai') { hosts.push(u.host); return new Response('jina text '.repeat(30), { status: 200 }) }
    if (u.host === 'api.firecrawl.dev') {
      hosts.push(u.host)
      return opts.firecrawl === 200
        ? new Response(JSON.stringify({ data: { markdown: 'firecrawl text', metadata: { title: 'FC' } } }), { status: 200 })
        : new Response('no', { status: opts.firecrawl ?? 500 })
    }
    if (u.host === 'site.example.test') { hosts.push(u.host); return new Response(PAGE, { status: 200, headers: { 'content-type': 'text/html' } }) }
    return realFetch(input, init)
  })
  return hosts
}

function setEnv(env: { key?: string; jina?: string; off?: string }) {
  for (const [name, v] of [['FIRECRAWL_API_KEY', env.key], ['MARKOS_JINA_READER', env.jina], ['MARKOS_DISABLE_JINA_FALLBACK', env.off]] as const) {
    if (v === undefined) delete process.env[name]
    else process.env[name] = v
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  setEnv(saved)
})

describe('the page reader', () => {
  it('by default never sends the URL to r.jina.ai: this computer reads the page itself', async () => {
    setEnv({})
    const hosts = stub()
    const page = await scrapeUrl(SITE)
    expect(hosts).toEqual(['site.example.test'])
    expect(page.title).toBe('Acme & Co')
    expect(page.description).toBe('Proof of skill')
    expect(page.content).toContain('Turns real work into proof.')
    expect(page.content).not.toContain('secret')
  })

  it('a failing Firecrawl falls back to a direct read, not to r.jina.ai', async () => {
    setEnv({ key: 'k' })
    const hosts = stub({ firecrawl: 500 })
    await scrapeUrl(SITE)
    expect(hosts).toEqual(['api.firecrawl.dev', 'site.example.test'])
  })

  it('Firecrawl is used when its key is set', async () => {
    setEnv({ key: 'k' })
    const hosts = stub({ firecrawl: 200 })
    expect((await scrapeUrl(SITE)).content).toBe('firecrawl text')
    expect(hosts).toEqual(['api.firecrawl.dev'])
  })

  it('r.jina.ai only with MARKOS_JINA_READER=1', async () => {
    setEnv({ jina: '1' })
    const hosts = stub()
    expect((await scrapeUrl(SITE)).content).toContain('jina text')
    expect(hosts).toEqual(['r.jina.ai'])
  })

  it('the old MARKOS_DISABLE_JINA_FALLBACK=1 still wins over the opt-in', async () => {
    expect(jinaReaderAllowed({ MARKOS_JINA_READER: '1', MARKOS_DISABLE_JINA_FALLBACK: '1' })).toBe(false)
    expect(jinaReaderAllowed({})).toBe(false)
    expect(jinaReaderAllowed({ MARKOS_JINA_READER: '1' })).toBe(true)
    setEnv({ jina: '1', off: '1' })
    const hosts = stub()
    await scrapeUrl(SITE)
    expect(hosts).toEqual(['site.example.test'])
  })

  it('Settings sees whether each reader is on, never the key', () => {
    expect(pageReader({ FIRECRAWL_API_KEY: 'secret-key' })).toEqual({ firecrawl: true, jina: false })
    expect(JSON.stringify(pageReader({ FIRECRAWL_API_KEY: 'secret-key' }))).not.toContain('secret-key')
  })

  it('only http and https pages are read directly', async () => {
    setEnv({})
    await expect(scrapeUrl('file:///etc/passwd')).rejects.toThrow(/only http and https/)
  })

  it('htmlToText keeps visible text and drops scripts, styles and comments', () => {
    const t = htmlToText('<p>a</p><!-- hidden --><script>x()</script><div>b &lt;c&gt;</div>')
    expect(t.content).toBe('a\nb <c>')
  })
})

describe('Keep everything on this computer (Slice 4a-1)', () => {
  it('with the switch on and FIRECRAWL_API_KEY set, no Firecrawl or r.jina.ai host is asked: this computer reads the page', async () => {
    setEnv({ key: 'fc-test', jina: '1' })
    const before = process.env.MARKOS_KEEP_LOCAL
    process.env.MARKOS_KEEP_LOCAL = '1'
    try {
      const hosts = stub({ firecrawl: 200 })
      const page = await scrapeUrl(SITE)
      expect(hosts).toEqual(['site.example.test'])
      expect(page.content).toContain('Turns real work into proof.')
    } finally {
      if (before === undefined) delete process.env.MARKOS_KEEP_LOCAL
      else process.env.MARKOS_KEEP_LOCAL = before
    }
  })
})
