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

  // Slice 7b-3 (D97): a pull request is an outside effect, so it has its rule too. The claim lives
  // inside openPullRequest itself (departures-7b), before its first write, so no caller can skip it;
  // the one caller is the founder route behind the nonce.
  const code = (f: string) => src(f).replace(/^\s*(\/\/|\*).*$/gm, '')
  it('openPullRequest( is called only by the founder route; the file that defines it calls outboxClaim( before its first write', () => {
    const named = files.filter(f => /\bopenPullRequest\(/.test(code(f)))
    expect(named.map(rel).sort()).toEqual(['app/api/engineer/[id]/route.ts', 'lib/engineer/open-pr.ts'])
    const callers = named.filter(f => /\bopenPullRequest\(/.test(code(f).replace(/export async function openPullRequest\(/, '')))
    expect(callers.map(rel)).toEqual(['app/api/engineer/[id]/route.ts'])
    const openPr = code(named.find(f => rel(f) === 'lib/engineer/open-pr.ts')!)
    const body = openPr.slice(openPr.indexOf('export async function openPullRequest('), openPr.indexOf('export async function checkWriteAccess('))
    expect(body).toMatch(/outboxClaim\(key, 'pull_request'/)
    expect(body).toMatch(/outboxSettle\(key, 'sent'\)/)
    expect(body).toMatch(/outboxSettle\(key, 'unsure'\)/)
    expect(body.indexOf("outboxClaim(key, 'pull_request'")).toBeGreaterThan(0)
    expect(body.indexOf("outboxClaim(key, 'pull_request'")).toBeLessThan(body.indexOf("method: 'POST'"))
  })

  it('githubWrite( is called only from lib/engineer/open-pr.ts, and its Test and status read send GETs only', () => {
    const callers = files.filter(f => /\bgithubWrite\s*(<[^>]*>)?\(/.test(code(f).replace(/export async function githubWrite<[^>]*>\(/, '')))
    expect(callers.map(rel)).toEqual(['lib/engineer/open-pr.ts'])
    const openPr = code(callers[0])
    const reads = openPr.slice(openPr.indexOf('export async function checkWriteAccess('))
    expect(reads).toMatch(/githubWrite/)
    expect(reads).not.toMatch(/method: '(POST|PUT|PATCH|DELETE)'/)
  })
})

