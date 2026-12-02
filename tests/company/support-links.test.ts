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
    for (const text of [rep('acme.com/a,'), rep('https://acme.com/x|'), rep('acme.com/(login'), rep('acme.com/a@')]) {
      const t0 = performance.now()
      cleanReply(text, ctx)
      expect(performance.now() - t0, text.slice(0, 20)).toBeLessThan(budget(1_500))
    }
  })
})
