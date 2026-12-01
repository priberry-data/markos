import { describe, expect, it } from 'vitest'
import { CHECKER_OFF_LINE, switchFor, weekLine } from '@/lib/ui/seat-room'
import { MAX_TRIES, UNCHECKED_PER_DAY } from '@/lib/company/checker'
import type { CallRow } from '@/lib/ui/calls'
import { IDLE_EVERY, LIVE_EVERY, nextPoll } from '@/components/team/live-run'
import { read, rel, sourceFiles } from './source'

// Slice 5a-6: the seat room's spend line, its switch, and when the live run polls. Pure.

const call = (provider: string, cost: number, local = false): CallRow => ({ provider, model: 'm', cost_usd: cost, status: 'ok', created_at: '2026-12-29T00:00:00Z', local, unknown: false })

describe('the seat room', () => {
  it('spend: plan, billed and local, from the week\'s calls', () => {
    expect(weekLine(0, [])).toBe('this week: no AI calls')
    expect(weekLine(2, [call('claude-code', 0), call('claude-code', 0)])).toBe('this week: 2 AI calls · uses your Claude plan')
    expect(weekLine(1, [call('ollama', 0, true)])).toBe('this week: 1 AI call · free on your computer')
    expect(weekLine(2, [call('anthropic', 0.25), call('anthropic', 0.5)])).toMatch(/^this week: 2 AI calls · .*\$0\.75/)
    // The count is tries (llm_calls), the cost the calls': one call that took 3 tries reads 3.
    expect(weekLine(3, [call('claude-code', 0)])).toBe('this week: 3 AI calls · uses your Claude plan')
  })

  it('the switch: Turn off for a working seat, Turn on for one you turned off, none for Myra or a tripped seat', () => {
    expect(switchFor('data', { status: 'active' })).toMatchObject({ button: 'off', line: expect.stringMatching(/^Turn off stops what it is doing now and cancels its open work/) })
    expect(switchFor('data', { status: 'off' })).toMatchObject({ button: 'on', line: expect.stringMatching(/^Off: it makes no AI calls/) })
    expect(switchFor('data', { status: 'active', tripped_at: '2026-12-29T00:00:00Z' })).toMatchObject({ button: null, href: '/settings' })
    expect(switchFor('chief_of_staff', { status: 'active' }).button).toBeNull()
    expect(switchFor('ea', { status: 'retired' }).button).toBeNull()
  })

  it('the Checker\'s switch says what happens to drafts while it is off (5a review)', () => {
    const off = switchFor('gate', { status: 'off' })
    expect(off.button).toBe('on')
    expect(off.line).toBe(CHECKER_OFF_LINE)
    expect(off.line).toMatch(/New drafts show “Not checked yet” and stay out of Approve all\./)
    // Round 2: no promise beyond what the queue does: its daily room and its tries.
    expect(off.line).toContain(`up to ${UNCHECKED_PER_DAY} a day`)
    expect(off.line).toContain(`after ${MAX_TRIES} tries waits for you to press Check again`)
    expect(off.line).not.toMatch(/then they go back to it/)
    expect(off.line).not.toMatch(/Myra/)
    expect(switchFor('gate', { status: 'active' })).toMatchObject({ button: 'off', line: expect.stringMatching(/^Turn off stops the check it is reading now/) })
  })

  it('the live run polls every 5 s while the tab is visible and a run is live, else every 60 s, and not while hidden', () => {
    expect(nextPoll(true, true)).toBe(LIVE_EVERY)
    expect(LIVE_EVERY).toBe(5000)
    expect(nextPoll(true, false)).toBe(IDLE_EVERY)
    expect(nextPoll(false, true)).toBeNull()
    expect(nextPoll(false, false)).toBeNull()
  })

  it('the seat page has the four parts and reads who it reports to from seats.reports_to; its copy is in glossary scope', () => {
    const page = read(sourceFiles('app').find(f => rel(f) === 'app/(dashboard)/team/[seat]/page.tsx')!)
    for (const id of ['now-heading', 'record-heading', 'switch-heading', 'job-heading']) expect(page, id).toContain(`id="${id}"`)
    expect(page).toMatch(/row\?\.reports_to/)
    const glossary = read(sourceFiles('tests').find(f => rel(f) === 'tests/ui/glossary.test.ts')!)
    expect(glossary).toContain("SCOPE_DIRS = ['app', 'components', 'lib/ui']")
  })
})
