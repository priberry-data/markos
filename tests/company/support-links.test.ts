import { describe, expect, it } from 'vitest'
import { budget } from './timing'
import { cleanReply } from '@/lib/company/support/clean-out'

// Review 6b round 5: a link ends at \ | ^ { } , ; ! * ( so what follows is checked on its own,
// and a kept link is still judged by everything a mail app's linker might carry it on to.

const ctx = { productUrl: 'https://acme.com', customerAddress: 'jo@cust.com', productAddresses: ['help@acme.com'] }
const body = (s: string) => cleanReply(s, ctx).body.split('\n\n')[0]

describe('a link ends where a mail app or a browser may end it', () => {
  it('the host after \\ | ^ { } , ; ! * ( is checked on its own and goes', () => {
    for (const c of ['acme.com/x\\evil.com', 'https://acme.com\\.evil.com', 'https://acme.com/x\\evil.com', 'acme.com/x|evil.com', 'https://acme.com/x|evil.com/pay',
      'acme.com/x^evil.com', 'acme.com/x{evil.com}', 'acme.com/x,evil.com', 'acme.com/x;evil.com', 'acme.com/x!evil.com', 'acme.com/x*evil.com', 'acme.com/(evil.com']) {
      expect(body(c), c).not.toMatch(/evil/)
      expect(body(c), c).toMatch(/^(https:\/\/)?acme\.com/)
    }
  })

  it('a link to your own site with those characters in it is still kept as written', () => {
    for (const c of ['See https://acme.com/docs/a,b for steps.', 'See https://acme.com/pricing;plan=pro now', 'See https://acme.com/wiki/Export_(CSV) here', 'Try https://acme.com/#!/billing today', 'See acme.com/help{1} ok', 'See https://acme.com/x*y please']) {
      expect(body(c), c).toBe(c)
    }
  })

  it('but not when what the link runs on to has an @ or sign-in, admin, reset or token words', () => {
    for (const c of ['https://acme.com/a,reset?token=1', 'https://acme.com/help(admin)', 'https://acme.com/x;login', 'acme.com/a!jo@evil.com', 'https://acme.com/a\\@evil.com']) {
      expect(body(c), c).toMatch(/\[link removed\]/)
      expect(body(c), c).not.toMatch(/^https:\/\/acme\.com\/[a-z]+[,(;!\\]/)
    }
    // The run ends at a space: words after it never count against the link.
    expect(body('See https://acme.com/help, then log in as usual')).toBe('See https://acme.com/help, then log in as usual')
  })

  it('a data: or javascript: link is still removed whole, not cut at ; , ! * ( or a backslash', () => {
    for (const c of ['data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==', 'javascript:x=1;y=2,z!w*v', 'data:text/html,go!now*x(y', 'vbscript:msgbox\\x|y^z{1}']) {
      const out = cleanReply(`Open ${c} now`, ctx).body.split('\n\n')[0]
      expect(out, c).toBe('Open [link removed] now')
    }
  })

  it('still linear at 256 KB', () => {
    const K = 262_144
    const rep = (s: string) => s.repeat(Math.ceil(K / s.length)).slice(0, K)
    for (const text of [rep('acme.com/a,'), rep('https://acme.com/x|'), rep('acme.com/(login'), rep('acme.com/a@'),
      // Slice 7c-5: many own-site links with a query, and one long query.
      rep('https://acme.com/?r=evil.com '), rep('acme.com/x?a=%2F%2F '), `https://acme.com/?r=${'%25'.repeat(K / 3)}`, `https://acme.com/?r=${'a.'.repeat(K / 2)}`,
      // Fix round 1: escaped fullwidth dots, read through undisguise().
      `https://acme.com/?r=${'a%EF%BC%8E'.repeat(K / 10)}`]) {
      const t0 = performance.now()
      cleanReply(text, ctx)
      expect(performance.now() - t0, text.slice(0, 20)).toBeLessThan(budget(1_500))
    }
  })
})

// Slice 7c-5 (D110): the link-cleaning follow-ups 6b logged (departures-6b items 70, 92). Each `it`
// failed on the code before 7c-5 (departures-7c item 72).
describe('Support follow-ups (D110): fewer honest links on your own site are removed', () => {
  it('sign-in words are looked for after the host, never in your own host: authentic.com/pricing stays on authentic.com', () => {
    const own = { productUrl: 'https://authentic.com', customerAddress: null }
    const first = (s: string) => cleanReply(s, own).body.split('\n\n')[0]
    for (const c of ['See https://authentic.com/pricing today.', 'See authentic.com/pricing today.', 'See https://www.authentic.com/docs/export today.', 'See https://help.authentic.com/faq today.']) {
      expect(first(c), c).toBe(c)
    }
    // After the host they still count, and so does a sign-in name in front of your own host.
    for (const c of ['https://authentic.com/login', 'https://authentic.com/pricing?token=1', 'https://authentic.com/x#reset', 'https://login.authentic.com/', 'https://admin.authentic.com/x', 'authentic.com/%6Cogin']) {
      expect(first(`See ${c} now`), c).toBe('See [link removed] now')
    }
  })

  it('a link to your own site whose query or fragment names another host loses the query', () => {
    const cases: Array<[string, string]> = [
      ['acme.com/?r=https%3A%2F%2Fevil.com', 'acme.com/'],
      ['https://acme.com/?next=https://evil.com', 'https://acme.com/'],
      ['https://acme.com/go?r=%252F%252Fevil.com', 'https://acme.com/go'],
      ['https://acme.com/x?r=//evil.com#top', 'https://acme.com/x'],
      ['https://acme.com/#/redirect?to=evil.com', 'https://acme.com/'],
      ['https://acme.com/x?u=http://10.0.0.1/', 'https://acme.com/x'],
      // A query that can't be read whole is dropped when it holds another host.
      ['https://acme.com/x?r=%E0%A4%A&u=evil.com', 'https://acme.com/x'],
    ]
    for (const [link, kept] of cases) expect(body(`Open ${link} please`), link).toBe(`Open ${kept} please`)
    // Fix round 1 (review S3): an escaped fullwidth or ideographic dot is a dot to a browser.
    for (const [link, kept] of [['acme.com/?r=%2F%2Fevil%EF%BC%8Ecom', 'acme.com/'], ['https://acme.com/go?next=//evil%E3%80%82com', 'https://acme.com/go'], ['https://acme.com/x?r=evil%EF%BD%A1com', 'https://acme.com/x']]) {
      expect(body(`Open ${link} please`), link).toBe(`Open ${kept} please`)
    }
    // The outside link inside a bare one is removed on its own, as before.
    expect(body('Open acme.com/?r=https://evil.com please')).toBe('Open acme.com/?r=[link removed] please')
    // A query naming only your own site, or no site, is kept (a guard: it passed before 7c-5 too).
    for (const c of ['https://acme.com/pricing?plan=pro', 'https://acme.com/?next=https://acme.com/pricing', 'https://acme.com/help?q=export%20csv', 'https://acme.com/docs?file=report.pdf', 'acme.com/x?ref=help.acme.com', 'https://acme.com/#!/billing', 'https://acme.com/?next=%2F%2Facme%EF%BC%8Ecom%2Fpricing']) {
      expect(body(`See ${c} now`), c).toBe(`See ${c} now`)
    }
  })
})
