import { describe, expect, it } from 'vitest'
import { MAILTO_MAX, mailtoAddress, mailtoEncode, mailtoFor } from '@/lib/ui/mailto'

// Send from my mail app (Slice 6b-1): the link your click opens. Pure.

describe('mailto links', () => {
  it('To, "Re:" subject and body, with line breaks as %0D%0A', () => {
    const l = mailtoFor({ to: 'pat@customer.test', subject: 'Re: Help & more', body: 'Hi Pat,\nThanks!\r\nBye (now)' })!
    expect(l.pasteBody).toBe(false)
    expect(l.href).toBe('mailto:pat@customer.test?subject=Re%3A%20Help%20%26%20more&body=Hi%20Pat%2C%0D%0AThanks%21%0D%0ABye%20%28now%29')
  })

  it('a body too long for the link stays out of it, to be pasted', () => {
    const l = mailtoFor({ to: 'pat@customer.test', subject: 'Re: x', body: 'y'.repeat(MAILTO_MAX) })!
    expect(l).toEqual({ href: 'mailto:pat@customer.test?subject=Re%3A%20x', pasteBody: true })
  })

  it('an address that could add a header or a recipient is refused', () => {
    for (const bad of ['a@b.test?bcc=c@d.test', 'a@b.test,c@d.test', 'a@b.test&cc=x', 'Pat <a@b.test>', 'a b@c.test', 'a@b.test%0Abcc']) {
      expect(mailtoAddress(bad), bad).toBeNull()
      expect(mailtoFor({ to: bad, subject: 's', body: 'b' }), bad).toBeNull()
    }
    expect(mailtoAddress(' pat+x@customer.test ')).toBe('pat+x@customer.test')
  })

  it('a subject can\'t break into headers', () => {
    expect(mailtoFor({ to: 'a@b.test', subject: 'Hi\r\nBcc: c@d.test', body: '' })!.href).toContain('subject=Hi%20Bcc%3A%20c%40d.test')
    expect(mailtoEncode("it's")).toBe('it%27s')
  })
})
