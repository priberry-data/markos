import { describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, refresh: () => {}, replace: () => {}, back: () => {}, prefetch: () => {} }),
  usePathname: () => '/',
}))
import { planTonight, type PlanInput } from '@/lib/company/planner'
import { tonightView, type TodayView } from '@/lib/ui/today'
import { TodayScreen } from '@/components/today/today'
import { WEEK_ONE, surfacesIn } from '@/lib/ui/surfaces'

// Today's "Tonight" line (Slice 4a-7): from the planner at render, with no AI call.
const input = (over: Partial<PlanInput>): PlanInput => ({
  asks: 3, repeats: [], products: [], portfolioReports: 0, topProductId: null, payer: 'plan', attemptCap: 40,
  minutesLeft: 300, testMinutesPerCall: null, usdPerCall: 0, stopsBy: '07:00', now: Date.parse('2026-12-10T02:00:00Z'), ...over,
})
const base: TodayView = { greeting: 'Good evening', status: { parts: ['No night shift yet', 'Next shift 02:00'], action: 'run' }, running: false, items: [], count: 0, overnight: null, asks: [] }

describe('the Tonight line', () => {
  it('says how many calls, when it stops and who pays, for each payer', () => {
    expect(tonightView(planTonight(input({ payer: 'local', testMinutesPerCall: 25 }))).line).toBe('Tonight: ≈ 10 AI calls · stops by 07:00 · free on your computer')
    expect(tonightView(planTonight(input({}))).line).toBe('Tonight: ≈ 10 AI calls · stops by 07:00 · uses your Claude plan')
    expect(tonightView(planTonight(input({ payer: 'billed', usdPerCall: 0.12, billedCapUsd: 5 }))).line).toBe('Tonight: ≈ 10 AI calls · stops by 07:00 · about $1.20 billed')
  })

  it('opens to tonight’s plan and what moved to tomorrow night, inside the status line (nothing new in week one)', () => {
    const view = tonightView(planTonight(input({ payer: 'local', testMinutesPerCall: 60, asks: 1, repeats: [{ id: 'r1', name: 'Weekly numbers', keeps: true }] })))
    expect(view.moved).toEqual(['Repeat · Weekly numbers'])
    const html = renderToStaticMarkup(createElement(TodayScreen, { view: { ...base, tonight: view } }))
    expect(html).toContain('Tonight: ≈ 4 AI calls · stops by 07:00 · free on your computer')
    expect(html).toContain('Moved to tomorrow night: Repeat · Weekly numbers')
    expect(html).toMatch(/<details data-surface="status-line"/)
    for (const s of surfacesIn(html)) expect(WEEK_ONE as readonly string[]).toContain(s)
  })

  it('shows nothing without a plan (no schedule, or a shift running)', () => {
    const html = renderToStaticMarkup(createElement(TodayScreen, { view: { ...base, tonight: null } }))
    expect(html).not.toContain('Tonight: ≈')
  })
})
