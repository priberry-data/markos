import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { db } from '@/lib/db'
import { MAX_OCTETS, buildCalendar, escapeText, eventUid, foldLine, utcStamp, type CalendarEvent } from '@/lib/company/ics'
import {
  CALENDAR_FILE_BUSY, PRIVACY_TITLE, addCalendarEvent, calendarDownload, calendarEvents, calendarFile, privacyEvent,
  setCalendarRenameForTests, trialEvent, writeCalendarFile,
} from '@/lib/company/calendar-file'
import { calendarCanMake } from '@/lib/company/gaps'
import { checkLocalRequest } from '@/lib/utils/local-guard'
import { readCalendar } from '../helpers/ics-read'
import { readSource } from '../source'
import { newProduct } from './work-helpers'

// Slice 7c-1 (D106): calendar files, built by code. RFC 5545's CRLF, 75-octet folding (never inside
// a UTF-8 character), escaping and UTC times; a UID from the event's own id, the same on every
// rewrite; a privacy event that never holds the customer's name, address or subject; no feed, no
// network address and no AI call. The file is checked with a strict test-only reader.

const repo = path.resolve(__dirname, '../..')
const at = (iso: string) => new Date(iso)
const ev = (o: Partial<CalendarEvent> = {}): CalendarEvent => ({
  kind: 'typed', id: '00000000-0000-4000-8000-000000000001', title: 'Call with the accountant', start: at('2027-01-05T14:30:00Z'),
  minutes: 45, stamp: at('2027-01-01T09:00:00Z'), ...o,
})
const lonelySurrogate = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/

// A calendar file's own bytes, CRLF kept: these files are made by MarkOS, not checked out by git, and
// their CRLF is what's tested, so they're read as bytes rather than through readSource.
const calendarText = (file: string) => fs.readFileSync(file).toString('utf8')

describe('the builder (pure)', () => {
  it('ends every line with CRLF, the last one too, and has no bare LF or CR', () => {
    const text = buildCalendar([ev(), ev({ id: '00000000-0000-4000-8000-000000000002', description: 'line one\nline two' })])
    expect(text.endsWith('\r\n')).toBe(true)
    expect(/[^\r]\n/.test(text)).toBe(false)
    expect(/\r(?!\n)/.test(text)).toBe(false)
    expect(readCalendar(text).events).toHaveLength(2)
  })

  it('folds at 75 octets without splitting a UTF-8 character', () => {
    const title = `${'Réunion trimestrielle avec l’équipe 会議 😀 '.repeat(8)}end`
    const text = buildCalendar([ev({ title })])
    for (const line of text.slice(0, -2).split('\r\n')) {
      expect(Buffer.byteLength(line, 'utf8'), line).toBeLessThanOrEqual(MAX_OCTETS)
      expect(lonelySurrogate.test(line), line).toBe(false)
      // Each physical line is whole UTF-8 by itself: encoding and decoding it changes nothing.
      expect(Buffer.from(line, 'utf8').toString('utf8')).toBe(line)
    }
    expect(text.split('\r\n').some(l => l.startsWith(' '))).toBe(true)
    expect(readCalendar(text).events[0].SUMMARY).toBe(title)
    // A short line is left alone; a long one folds with one space at each continuation.
    expect(foldLine('SUMMARY:short')).toBe('SUMMARY:short')
    const folded = foldLine(`SUMMARY:${'é'.repeat(100)}`)
    expect(folded.split('\r\n').every((l, i) => i === 0 || l.startsWith(' '))).toBe(true)
  })

  it('escapes commas, semicolons, backslashes and newlines, and reads back the same', () => {
    const title = 'a, b; c\\d\ne\r\nf'
    expect(escapeText(title)).toBe('a\\, b\\; c\\\\d\\ne\\nf')
    const text = buildCalendar([ev({ title })])
    expect(text).toContain('SUMMARY:a\\, b\\; c\\\\d\\ne\\nf\r\n')
    expect(readCalendar(text).events[0].SUMMARY).toBe('a, b; c\\d\ne\nf')
  })

  it('writes every time in UTC with a Z', () => {
    const e = readCalendar(buildCalendar([ev({ start: new Date('2027-01-05T15:30:00+01:00') })])).events[0]
    for (const k of ['DTSTART', 'DTEND', 'DTSTAMP']) expect(e[k], k).toMatch(/^\d{8}T\d{6}Z$/)
    expect(e.DTSTART).toBe('20270105T143000Z')
    expect(e.DTEND).toBe('20270105T151500Z')
    expect(utcStamp(at('2027-01-01T00:00:00.000Z'))).toBe('20270101T000000Z')
  })

  it('gives an event the same UID every time it is built, from its kind and id', () => {
    const one = readCalendar(buildCalendar([ev()])).events[0].UID
    const two = readCalendar(buildCalendar([ev({ title: 'Renamed', start: at('2027-02-01T10:00:00Z') })])).events[0].UID
    expect(one).toBe(two)
    expect(one).toBe(eventUid('typed', '00000000-0000-4000-8000-000000000001'))
    expect(eventUid('privacy', 'x')).not.toBe(eventUid('typed', 'x'))
  })

  it('holds no feed, address or person: no URL, organizer, attendee or refresh line', () => {
    const text = buildCalendar([ev(), privacyEvent({ id: '00000000-0000-4000-8000-000000000003', deadline_at: '2027-02-01T10:00:00Z', received_at: '2027-01-01T10:00:00Z' })])
    expect(text).not.toMatch(/^(URL|ORGANIZER|ATTENDEE|REFRESH-INTERVAL|X-PUBLISHED-TTL|SOURCE)[;:]/m)
    expect(text).not.toMatch(/https?:/i)
  })

  it('dates a trial’s last night from the nights still to count, or from the last night counted', () => {
    const now = new Date(2027, 0, 10, 15, 0).getTime()
    const running = trialEvent({ key: 'designer', name: 'Designer', trial_started_at: '2027-01-01T10:00:00Z', trial_nights: ['2027-1-2', '2027-1-3', '2027-1-4'] }, now)
    expect(running.start.getTime()).toBe(new Date(2027, 0, 21, 9, 0).getTime())
    expect(running.title).toBe('Designer’s trial: night 14')
    const extended = trialEvent({ key: 'designer', name: 'Designer', trial_started_at: '2027-01-01T10:00:00Z', trial_nights: ['2027-1-2'], trial_extended: true }, now)
    expect(extended.start.getTime()).toBe(new Date(2027, 0, 30, 9, 0).getTime())
    const nights = Array.from({ length: 14 }, (_, i) => `2027-1-${i + 2}`)
    const done = trialEvent({ key: 'designer', name: 'Designer', trial_started_at: '2027-01-01T10:00:00Z', trial_nights: nights }, now + 9 * 86400_000)
    expect(done.start.getTime()).toBe(new Date(2027, 0, 15, 9, 0).getTime())
  })

  it('fix round 1 (review D1): the date comes from the night the count belongs to, so it is the same before and after midnight', () => {
    const trial = (nights: string[], now: number) => trialEvent({ key: 'designer', name: 'Designer', trial_started_at: new Date(2027, 0, 1, 10).toISOString(), trial_nights: nights }, now).start.getTime()
    const day15 = new Date(2027, 0, 15, 9, 0).getTime()
    // 23:30, a night started at 22:00 has already counted the night of the 5th.
    expect(trial(['2027-1-2', '2027-1-3', '2027-1-4', '2027-1-5'], new Date(2027, 0, 4, 23, 30).getTime())).toBe(day15)
    // The next afternoon: the same date.
    expect(trial(['2027-1-2', '2027-1-3', '2027-1-4', '2027-1-5'], new Date(2027, 0, 5, 15, 0).getTime())).toBe(day15)
    // 01:00, before the 02:00 night counts the 5th.
    expect(trial(['2027-1-2', '2027-1-3', '2027-1-4'], new Date(2027, 0, 5, 1, 0).getTime())).toBe(day15)
    // The afternoon before: the same date.
    expect(trial(['2027-1-2', '2027-1-3', '2027-1-4'], new Date(2027, 0, 4, 15, 0).getTime())).toBe(day15)
  })

  it('fix round 1 (review D2): a trial\'s date carries a SEQUENCE that rises when its date or title moves, and a DTSTAMP from when it moved; the same facts give the same bytes', () => {
    const s = { key: 'designer', name: 'Designer', trial_started_at: new Date(2027, 0, 1, 10).toISOString(), trial_nights: ['2027-1-2', '2027-1-3', '2027-1-4'] }
    const read = (o: Partial<typeof s> & { trial_extended?: boolean }, now: number) => readCalendar(buildCalendar([trialEvent({ ...s, ...o }, now)])).events[0]
    const first = read({}, new Date(2027, 0, 4, 15).getTime())
    expect(first.SEQUENCE).toBe('0')
    expect(buildCalendar([trialEvent(s, new Date(2027, 0, 4, 15).getTime())])).toBe(buildCalendar([trialEvent(s, new Date(2027, 0, 4, 18).getTime())]))
    // A night that didn't count (Away, Pause, the role off): the date moves a day later.
    const moved = read({}, new Date(2027, 0, 5, 15).getTime())
    expect(moved.DTSTART > first.DTSTART).toBe(true)
    expect(Number(moved.SEQUENCE)).toBeGreaterThan(Number(first.SEQUENCE))
    expect(moved.DTSTAMP > first.DTSTAMP).toBe(true)
    expect(moved.DTSTAMP <= utcStamp(new Date(2027, 0, 5, 15))).toBe(true)
    expect(moved.UID).toBe(first.UID)
    // Extend: a new title and date, and a higher SEQUENCE.
    const extended = read({ trial_extended: true }, new Date(2027, 0, 5, 15).getTime())
    expect(extended.SUMMARY).toBe('Designer’s trial: night 21')
    expect(Number(extended.SEQUENCE)).toBeGreaterThan(Number(moved.SEQUENCE))
    // Privacy and typed dates never move: SEQUENCE 0.
    expect(readCalendar(buildCalendar([ev()])).events[0].SEQUENCE).toBe('0')
  })

  it('makes no AI call and no network request: neither file imports the AI or fetches', () => {
    for (const f of ['lib/company/ics.ts', 'lib/company/calendar-file.ts']) {
      const src = readSource(path.join(repo, f))
      expect(src, f).not.toMatch(/from '(@\/lib\/llm|\.\/llm|@\/lib\/company\/llm|ai)['/]/)
      expect(src, f).not.toMatch(/\bfetch\(|node:https?|node:net/)
      expect(src, f).not.toMatch(/lib\/engineer/)
    }
  })
})

describe('the combined file and the downloads (test database)', () => {
  const PLANTED = { name: 'Planted Persona', address: 'planted.persona@customer.test', subject: 'PLANTED-SUBJECT about my account' }
  let productId = ''
  let messageId = ''
  const gapIds: string[] = []
  const typedIds: string[] = []
  const home = process.env.MARKOS_HOME

  beforeAll(async () => {
    productId = await newProduct('TEST: calendar files')
    const now = new Date().toISOString()
    const { data, error } = await db().from('support_messages').insert({
      product_id: productId, source: 'paste', from_address: `${PLANTED.name} <${PLANTED.address}>`, subject: PLANTED.subject,
      received_at: now, state: 'triaged', privacy_request: true, category: 'privacy',
      deadline_at: new Date(Date.now() + 20 * 86400_000).toISOString(), created_at: now, updated_at: now,
    }).select('id').single()
    if (error) throw error
    messageId = data.id as string
  })

  afterEach(() => {
    setCalendarRenameForTests(null)
    process.env.MARKOS_HOME = home
  })

  afterAll(async () => {
    if (typedIds.length) await db().from('calendar_events').delete().in('id', typedIds)
    if (gapIds.length) await db().from('gaps').delete().in('id', gapIds)
    await db().from('support_messages').delete().eq('product_id', productId)
    await db().from('products').delete().eq('id', productId)
  })

  async function gap(o: { capability?: string; tainted?: boolean } = {}): Promise<string> {
    const { data, error } = await db().from('gaps').insert({ capability: o.capability ?? 'calendar', why: 'TEST: book a meeting', tainted: o.tainted ?? false, created_at: new Date().toISOString() }).select('id').single()
    if (error) throw error
    gapIds.push(data.id as string)
    return data.id as string
  }

  it('a privacy event holds none of the planted sender’s name, address or subject', async () => {
    const w = await writeCalendarFile()
    const text = calendarText(w.file)
    const one = (await calendarDownload(`privacy:${messageId}`))!
    for (const t of [text, one.text]) {
      expect(t).toContain(`UID:${eventUid('privacy', messageId)}`)
      for (const planted of ['Planted', 'planted', 'Persona', 'customer.test', 'PLANTED-SUBJECT']) expect(t).not.toContain(planted)
    }
    const read = readCalendar(one.text).events
    expect(read).toHaveLength(1)
    expect(read[0].SUMMARY).toBe(PRIVACY_TITLE)
  })

  it('the reader reads every event the file holds, and a rewrite keeps each UID', async () => {
    const id = await addCalendarEvent({ title: 'TEST: dentist, then lunch; 2 people', startsAt: '2027-03-01T08:00:00Z', minutes: 60 })
    typedIds.push(id)
    const first = calendarText(calendarFile())
    const events = await calendarEvents()
    const read = readCalendar(first).events
    expect(read).toHaveLength(events.length)
    expect(read.map(e => e.UID).sort()).toEqual(events.map(e => eventUid(e.kind, e.id)).sort())
    expect(read.find(e => e.UID === eventUid('typed', id))!.SUMMARY).toBe('TEST: dentist, then lunch; 2 people')
    // A second event rewrites the file; the first event's UID is unchanged.
    const id2 = await addCalendarEvent({ title: 'TEST: second', startsAt: '2027-03-02T08:00:00Z', minutes: 30 })
    typedIds.push(id2)
    const again = readCalendar(calendarText(calendarFile())).events
    expect(again.find(e => e.SUMMARY === 'TEST: dentist, then lunch; 2 people')!.UID).toBe(eventUid('typed', id))
    // Unchanged facts: the same text, and no write.
    expect((await writeCalendarFile()).changed).toBe(false)
  })

  it('a handled privacy request leaves the file', async () => {
    await db().from('support_messages').update({ state: 'handled' }).eq('id', messageId)
    try {
      await writeCalendarFile()
      expect(calendarText(calendarFile())).not.toContain(eventUid('privacy', messageId))
      expect(await calendarDownload(`privacy:${messageId}`)).toBeNull()
    } finally {
      await db().from('support_messages').update({ state: 'triaged' }).eq('id', messageId)
    }
  })

  it('writes into a folder whose path has a space (Windows: under a user name with one)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'markos cal '))
    process.env.MARKOS_HOME = path.join(dir, 'Mark OS home')
    try {
      const w = await writeCalendarFile()
      expect(w.file).toBe(path.join(dir, 'Mark OS home', 'calendar', 'markos.ics'))
      expect(readCalendar(calendarText(w.file)).events.length).toBe(w.events)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('a rename refused while a calendar app holds the file is tried once more, then a plain error', async () => {
    await writeCalendarFile()
    const file = calendarFile()
    const before = calendarText(file)
    const busy = () => Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' })
    // Once busy: the second try goes through.
    let tries = 0
    setCalendarRenameForTests((from, to) => { tries++; if (tries === 1) throw busy(); fs.renameSync(from, to) })
    const id = await addCalendarEvent({ title: 'TEST: busy once', startsAt: '2027-03-03T08:00:00Z', minutes: 15 })
    typedIds.push(id)
    expect(tries).toBe(2)
    expect(calendarText(file)).toContain(eventUid('typed', id))
    // Always busy: a plain error, the old file kept whole, no temporary file left behind.
    const kept = calendarText(file)
    setCalendarRenameForTests(() => { throw busy() })
    await db().from('calendar_events').delete().eq('id', id)
    await expect(writeCalendarFile()).rejects.toThrow(CALENDAR_FILE_BUSY)
    expect(calendarText(file)).toBe(kept)
    expect(fs.readdirSync(path.dirname(file)).filter(f => f.endsWith('.tmp'))).toEqual([])
    expect(before.length).toBeGreaterThan(0)
  })

  it('Make a calendar file: your words only, on an open unmarked calendar card; anything else is refused', async () => {
    expect(calendarCanMake({ capability: 'calendar', state: 'open' }, { marked: false })).toBe(true)
    expect(calendarCanMake({ capability: 'calendar', state: 'open' }, { marked: true })).toBe(false)
    expect(calendarCanMake({ capability: 'write_code', state: 'open' }, { marked: false })).toBe(false)
    const { POST } = await import('@/app/api/calendar/events/route')
    const post = (body: Record<string, unknown>) => POST(new Request('http://localhost/api/calendar/events', { method: 'POST', body: JSON.stringify(body) }))
    const ok = await post({ title: 'TEST: book the venue', startsAt: '2027-04-01T09:00:00Z', minutes: 30, gapId: await gap() })
    expect(ok.status).toBe(200)
    const json = await ok.json() as { id: string; download: string }
    typedIds.push(json.id)
    expect(json.download).toBe(`/api/calendar/file?event=typed:${json.id}`)
    expect((await post({ title: 'TEST: x', startsAt: '2027-04-01T09:00:00Z', minutes: 30, gapId: await gap({ tainted: true }) })).status).toBe(400)
    expect((await post({ title: 'TEST: x', startsAt: '2027-04-01T09:00:00Z', minutes: 30, gapId: await gap({ capability: 'write_code' }) })).status).toBe(400)
    expect((await post({ title: '  ', startsAt: '2027-04-01T09:00:00Z', minutes: 30 })).status).toBe(400)
    expect((await post({ title: 'TEST: x', startsAt: 'soon', minutes: 30 })).status).toBe(400)
    expect((await post({ title: 'TEST: x', startsAt: '2027-04-01T09:00:00Z', minutes: 7 })).status).toBe(400)
    // The download: a calendar file, never cached; an unknown date is a 404.
    const { GET } = await import('@/app/api/calendar/file/route')
    const got = await GET(new Request(`http://localhost${json.download}`))
    expect(got.headers.get('content-type')).toBe('text/calendar; charset=utf-8')
    expect(got.headers.get('content-disposition')).toBe('attachment; filename="markos-typed.ics"')
    expect(readCalendar(await got.text()).events[0].SUMMARY).toBe('TEST: book the venue')
    expect((await GET(new Request('http://localhost/api/calendar/file?event=typed:00000000-0000-4000-8000-00000000dead'))).status).toBe(404)
    expect((await GET(new Request('http://localhost/api/calendar/file?event=../../etc'))).status).toBe(404)
  })

  it('fix round 1 (review data N9): one stored date the file can\'t hold is skipped, never blocks the file; a new one is refused', async () => {
    const id = await addCalendarEvent({ title: 'TEST: a fine date', startsAt: '2027-05-01T08:00:00Z', minutes: 30 })
    typedIds.push(id)
    const { data, error } = await db().from('calendar_events').insert({ title: 'TEST: a year no calendar holds', starts_at: '20270-01-05T09:00:00Z', minutes: 30 }).select('id').single()
    if (error) throw error
    typedIds.push(data.id as string)
    const w = await writeCalendarFile()
    const read = readCalendar(calendarText(w.file)).events
    expect(read.some(e => e.SUMMARY === 'TEST: a fine date')).toBe(true)
    expect(read.some(e => e.SUMMARY === 'TEST: a year no calendar holds')).toBe(false)
    expect(await calendarDownload(`typed:${data.id}`)).toBeNull()
    await expect(addCalendarEvent({ title: 'TEST: x', startsAt: '+020270-01-05T09:00:00.000Z', minutes: 30 })).rejects.toThrow('Pick a date and a time.')
  })

  it('making or removing an event is a change: without the window’s nonce it is refused', () => {
    const req = { method: 'POST', host: 'localhost:3001', origin: 'http://localhost:3001', secFetchSite: 'same-origin', token: null, nonce: null, path: '/api/calendar/events' }
    expect(checkLocalRequest(req, 'tok', 'n'.repeat(64)).ok).toBe(false)
    expect(checkLocalRequest({ ...req, method: 'DELETE' }, 'tok', 'n'.repeat(64)).ok).toBe(false)
    expect(checkLocalRequest({ ...req, nonce: 'n'.repeat(64) }, 'tok', 'n'.repeat(64)).ok).toBe(true)
    // A download is a read, and only for this computer's own name.
    expect(checkLocalRequest({ ...req, method: 'GET', host: 'evil.example' }, 'tok', 'n'.repeat(64)).ok).toBe(false)
  })
})
