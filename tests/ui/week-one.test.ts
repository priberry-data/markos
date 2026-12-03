// The week-one surface (design §9): a fresh install shows only the first column. Today is
// rendered from a fresh-install view (one product, no nights, no asks) and its regions are
// read from data-surface; anything outside WEEK_ONE fails.
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { TodayScreen } from '@/components/today/today'
import { TeamScreen } from '@/components/team/roster'
import { rosterFrom } from '@/lib/ui/team'
import type { InboxItem } from '@/lib/engine/execs/inbox'
import { statusLine, type TodayView } from '@/lib/ui/today'
import { surfacesIn, TODAY_REQUIRED, WEEK_ONE } from '@/lib/ui/surfaces'
import { AskBar } from '@/components/shell/ask-bar'
import { priceText } from '@/lib/company/price-text'
import { readSource } from '../source'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, refresh: () => {}, replace: () => {}, back: () => {}, prefetch: () => {} }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
  redirect: () => { throw new Error('redirect') },
  notFound: () => { throw new Error('notFound') },
}))

const fresh: TodayView = {
  greeting: 'Good morning',
  status: statusLine({ running: null, last: null, schedule: { hour: 2 } }),
  running: false,
  items: [],
  count: 0,
  overnight: null,
  asks: [],
}

const render = (view: TodayView) => renderToStaticMarkup(createElement(TodayScreen, { view, tz: 'UTC' }))

describe('week one', () => {
  it('JSX in components compiles in tests (react-jsx)', () => {
    expect(render(fresh)).toContain('Good morning')
  })

  it('a fresh install shows only week-one regions, and all of Today’s', () => {
    const got = surfacesIn(render(fresh))
    for (const s of got) expect(WEEK_ONE as readonly string[], s).toContain(s)
    for (const s of TODAY_REQUIRED) expect(got, s).toContain(s)
    expect(got).not.toContain('review-row')
  })

  it('a fresh install shows no Monday page (5b-5), and the palette offers no This week', () => {
    expect(render(fresh)).not.toContain('data-week-summary')
    expect(render({ ...fresh, week: null })).not.toContain('data-week-summary')
    expect(readSource(join(process.cwd(), 'lib/ui/palette.ts'))).toMatch(/if \(state\.week\) out\.push/)
  })

  it('no goals strip, scoreboard, meetings tiles or team grid', () => {
    const html = render(fresh)
    for (const gone of [/Scoreboard/i, /goals/i, /meeting/i, /Your team/i, /notification/i]) expect(html).not.toMatch(gone)
  })

  it('with a decision and drafts waiting, still only week-one regions; the counts agree', () => {
    const items: InboxItem[] = [
      { key: 'decision:00000000-0000-0000-0000-0000000000d1', kind: 'decision', title: 'Raise the price?', detail: 'Recommended: yes', product: null, count: 1, href: '/what-happened/00000000-0000-0000-0000-000000000001#brief', exec: 'cfo', recommendation: 'Raise to $12', decisionId: '00000000-0000-0000-0000-0000000000d1', tainted: false, top: true },
      { key: 'posts-p1', kind: 'posts', title: '3 posts to approve', detail: 'Approving schedules them', product: null, count: 3, href: '/review' },
      { key: 'outreach-p1', kind: 'outreach', title: '1 outreach message to review', detail: 'x', product: null, count: 1, href: '/review?tab=outreach' },
    ]
    const html = render({ ...fresh, items, count: 5 })
    const got = surfacesIn(html)
    for (const s of got) expect(WEEK_ONE as readonly string[], s).toContain(s)
    expect(got).toContain('review-row')
    expect(html).toContain('Review 4 drafts')
    expect(html).toMatch(/Needs you<span[^>]*> · <!-- -->5<\/span>|Needs you<span[^>]*> · 5<\/span>/)
    for (const verb of ['Approve', 'Edit', 'Not now', '>No<']) expect(html).toContain(verb)
    expect(html).toContain('Recommended:')
  })

  it('a clarify question shows its answers as buttons; a marked decision takes no one-click answer', () => {
    const clarify: InboxItem = {
      key: 'decision:00000000-0000-0000-0000-0000000000c1', kind: 'clarify', title: 'Which product do you mean?', detail: 'Pick an answer, or write your own', product: null, count: 1,
      href: '/asks/00000000-0000-0000-0000-0000000000a1', directiveId: '00000000-0000-0000-0000-0000000000a1', decisionId: '00000000-0000-0000-0000-0000000000c1', options: ['Tare', 'Crumple'], tainted: false, top: true,
    }
    const html = render({ ...fresh, items: [clarify], count: 1 })
    for (const s of surfacesIn(html)) expect(WEEK_ONE as readonly string[], s).toContain(s)
    for (const o of ['Tare', 'Crumple']) expect(html).toMatch(new RegExp(`<button[^>]*>${o}</button>`))
    expect(html).toContain('Write your own')
    expect(html).toContain('>No<')

    const marked: InboxItem = {
      key: 'decision:00000000-0000-0000-0000-0000000000d2', kind: 'decision', title: 'Reply to the unhappy customer?', detail: 'Recommended: x', product: null, count: 1,
      href: '/', exec: 'cx', recommendation: 'Send the apology', decisionId: '00000000-0000-0000-0000-0000000000d2', tainted: true, top: true,
    }
    const one = render({ ...fresh, items: [marked], count: 1 })
    expect(one).toContain('Write it in the Ask bar')
    expect(one).not.toContain('Approve')
    // More than 3 decisions: the rest wait under "(n) more waiting", still inside Needs you.
    const many = render({ ...fresh, items: [0, 1, 2, 3].map(i => ({ ...clarify, key: `decision:00000000-0000-0000-0000-00000000000${i}`, top: i < 3 })), count: 4 })
    expect(many).toContain('1 more waiting')
    for (const s of surfacesIn(many)) expect(WEEK_ONE as readonly string[], s).toContain(s)
  })

  it('a brief decision with nothing recommended offers no Approve, only your answer', () => {
    const q: InboxItem = {
      key: 'decision:00000000-0000-0000-0000-0000000000d9', kind: 'decision', title: 'What should the launch date be?', detail: 'A question for you: answer it in your own words', product: null, count: 1,
      href: '/', exec: 'cmo', recommendation: '', decisionId: '00000000-0000-0000-0000-0000000000d9', tainted: false, top: true,
    }
    const html = render({ ...fresh, items: [q], count: 1 })
    expect(html).toContain('Answer in the Ask bar')
    expect(html).not.toMatch(/>Approve</)
    expect(html).not.toContain('Recommended:')
  })

  it('the minutes-here-today line is part of the existing status line region, not a new surface (4b-6)', () => {
    // Before the first minute, nothing at all.
    expect(render(fresh)).not.toContain('here today')
    const html = render({ ...fresh, minutesToday: 12 })
    expect(html).toContain('12 minutes here today')
    const got = surfacesIn(html)
    expect(got.sort()).toEqual(surfacesIn(render(fresh)).sort())
    for (const s of got) expect(WEEK_ONE as readonly string[], s).toContain(s)
    expect(html).toMatch(/<footer data-surface="status-line"[^>]*>12 minutes here today<\/footer>/)
  })

  it('the price line is part of the Ask bar, not a new region', () => {
    const price = priceText({ calls: [2, 4], minutes: null, label: 'unknown', measured: false })
    const html = renderToStaticMarkup(createElement(AskBar, { price }))
    expect(surfacesIn(html)).toEqual(['ask-bar'])
    // Shown only while there is text, so an empty bar says nothing about price.
    expect(html).not.toContain(price.line)
    // The empty bar can't render it, so read the element that does: no region of its own.
    const src = readSource(join(process.cwd(), 'components/shell/ask-bar.tsx'))
    const el = src.split('\n').filter(l => l.includes('{price.line}'))
    expect(el).toHaveLength(1)
    expect(el[0]).not.toMatch(/data-surface/)
  })

  it('Team on a fresh install: only week-one regions, the Chief of Staff and “8 more” (7a-1: Quality checks and Platform retired)', () => {
    const view = rosterFrom({ paused: false, status: {}, failed: {}, callsToday: {}, activeThisWeek: [], needs: {} })
    const html = renderToStaticMarkup(createElement(TeamScreen, { view }))
    const got = surfacesIn(html)
    for (const s of got) expect(WEEK_ONE as readonly string[], s).toContain(s)
    expect(got).toEqual(expect.arrayContaining(['team-working', 'team-more']))
    expect(html).toContain('8 more join when there’s work')
    for (const gone of [/open roles/i, /Scoreboard/i, /notification/i]) expect(html).not.toMatch(gone)
    // 6a-3: the tile line and "+ Add a role", and no proposal: nothing seeds a hire card, and only
    // gaps, a typed ask naming a role, or your own click on "+ Add a role" make one.
    expect(html).toContain('5 roles you can add')
    expect(html).toContain('+ Add a role')
    expect(readSource(join(process.cwd(), 'supabase/migrations/20261231100000_hire.sql'))).not.toMatch(/insert into decisions/i)
    for (const f of ['lib/company/onboarding.ts', 'lib/engine/execs/night.ts']) expect(readSource(join(process.cwd(), f)), f).not.toMatch(/\bpropose(Template|FromAsk)?\(|maybePropose\(/)
  })
})
