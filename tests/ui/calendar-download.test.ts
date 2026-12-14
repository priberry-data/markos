import { describe, expect, it } from 'vitest'
import { fetchCalendarFile } from '@/components/today/calendar-file'
import { rel, sourceFiles } from './source'
import { readSource } from '../source'

// Fix round 1 (review 7c claims F11): "Add to calendar" asks first and saves only a calendar file.
// A plain link with `download` could save MarkOS's error ("That date isn't in MarkOS any more.") as
// a file; the button shows it as a message instead.

const answer = (body: string, status: number, type: string) => async () => new Response(body, { status, headers: { 'Content-Type': type } })

describe('Add to calendar saves a calendar file or says why not', () => {
  it('a 404 or a 500 is a message, never a file', async () => {
    expect(await fetchCalendarFile('/api/calendar/file?event=trial:x', answer(JSON.stringify({ error: 'That date isn’t in MarkOS any more.' }), 404, 'application/json')))
      .toEqual({ ok: false, error: 'That date isn’t in MarkOS any more.' })
    expect(await fetchCalendarFile('/api/calendar/file?event=all', answer('oops', 500, 'text/plain')))
      .toEqual({ ok: false, error: 'MarkOS couldn’t make the calendar file. Try again.' })
    // A 200 that isn't a calendar file is refused too.
    expect((await fetchCalendarFile('/api/calendar/file?event=all', answer('<html>', 200, 'text/html'))).ok).toBe(false)
  })

  it('a calendar file comes back with its name', async () => {
    const res = async () => new Response('BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n', { status: 200, headers: { 'Content-Type': 'text/calendar; charset=utf-8', 'Content-Disposition': 'attachment; filename="markos-trial.ics"' } })
    const got = await fetchCalendarFile('/api/calendar/file?event=trial:designer', res)
    expect(got.ok).toBe(true)
    if (got.ok) {
      expect(got.name).toBe('markos-trial.ics')
      expect(await got.blob.text()).toBe('BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n')
    }
  })

  it('no screen links straight to a calendar file with `download`', () => {
    const files = sourceFiles('app', 'components').map(rel)
    const found = files.filter(f => /href=\{?[`'"]\/api\/calendar\/file[^>]*\bdownload\b/.test(readSource(f)))
    expect(found).toEqual([])
  })
})
