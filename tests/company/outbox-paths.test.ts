import { describe, expect, it } from 'vitest'
import { join } from 'node:path'
import { repo } from '../ui/pages'
import { read, rel, sourceFiles } from '../ui/source'

// Slice 4b-3: every place that sends an email or a post records it in the outbox. A source scan
// (CRLF normalised, so a Windows checkout reads the same).
const src = (f: string) => read(f).replace(/\r\n/g, '\n')
const files = sourceFiles('lib', 'app')

describe('the outbox', () => {
  it('every file that calls sendEmail( also calls outboxClaim(', () => {
    const senders = files.filter(f => rel(f) !== 'lib/api/resend.ts' && /\bsendEmail\(/.test(src(f).replace(/^\s*(\/\/|\*).*$/gm, '')))
    expect(senders.map(rel).sort()).toEqual([
      'app/api/customers/[id]/send/route.ts', 'app/api/outreach/[id]/send/route.ts', 'app/api/pipeline/[id]/send/route.ts', 'lib/company/brief-email.ts',
    ])
    for (const f of senders) expect(src(f), rel(f)).toMatch(/\boutboxClaim\(/)
  })

  it('postTo( is called only by the publisher, which posts only rows claim_post claimed (and claim_post writes the outbox row)', () => {
    const posters = files.filter(f => /\bpostTo\(/.test(src(f).replace(/^\s*(\/\/|\*).*$/gm, '').replace(/export async function postTo\(/, '')))
    expect(posters.map(rel)).toEqual(['lib/social/publish.ts'])
    const publish = src(posters[0])
    expect(publish).toMatch(/rpc\('claim_post'/)
    expect(publish).toMatch(/outboxSettleItem\('post', item\.id, 'sent'\)/)
    const migration = read(join(repo, 'supabase', 'migrations', '20261228200100_outbox.sql'))
    expect(migration).toMatch(/create or replace function claim_post[\s\S]*insert into outbox/)
  })
})
