// The week-one surface (design §9): a fresh install shows only the first column. Today is
// rendered from a fresh-install view (one product, no nights, no asks) and its regions are
// read from data-surface; anything outside WEEK_ONE fails.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { TodayScreen } from '@/components/today/today'
import { TeamScreen } from '@/components/team/roster'
import { rosterFrom } from '@/lib/ui/team'
import type { InboxItem } from '@/lib/engine/execs/inbox'
import { statusLine, type TodayView } from '@/lib/ui/today'
import { surfacesIn, TODAY_REQUIRED, WEEK_ONE } from '@/lib/ui/surfaces'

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

  it('no goals strip, scoreboard, meetings tiles or team grid', () => {
    const html = render(fresh)
    for (const gone of [/Scoreboard/i, /goals/i, /meeting/i, /Your team/i, /notification/i]) expect(html).not.toMatch(gone)
  })

  it('with a decision and drafts waiting, still only week-one regions; the counts agree', () => {
    const items: InboxItem[] = [
      { key: 'decision:00000000-0000-0000-0000-000000000001:0', kind: 'decision', title: 'Raise the price?', detail: 'Recommended: yes', product: null, count: 1, href: '/what-happened/00000000-0000-0000-0000-000000000001#brief', exec: 'cfo', recommendation: 'Raise to $12' },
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

  it('Team on a fresh install: only week-one regions, the Chief of Staff and “11 more”', () => {
    const view = rosterFrom({ paused: false, status: {}, failed: {}, callsToday: {}, activeThisWeek: [], needs: {} })
    const html = renderToStaticMarkup(createElement(TeamScreen, { view }))
    const got = surfacesIn(html)
    for (const s of got) expect(WEEK_ONE as readonly string[], s).toContain(s)
    expect(got).toEqual(expect.arrayContaining(['team-working', 'team-more']))
    expect(html).toContain('11 more join when there’s work')
    for (const gone of [/open roles/i, /Scoreboard/i, /notification/i]) expect(html).not.toMatch(gone)
  })
})
