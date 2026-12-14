// Calendar files (Slice 7c-1, D106), built by code: RFC 5545 text with CRLF line ends, lines
// folded at 75 octets (never inside a UTF-8 character), text escaped, every time in UTC with a Z,
// and a UID that comes from the event's own id, so a rewrite gives the same UID. Pure: no database,
// no file, no clock of its own, no AI call and no network. A file holds no URL, organizer or
// attendee, so importing it subscribes to nothing and invites no one.

/** One event, as code made it. Every text field is code's words or the founder's own typed words. */
export interface CalendarEvent {
  /** What it is and its id, e.g. `privacy` and a message id: the UID is built from these. */
  kind: 'privacy' | 'trial' | 'typed'
  id: string
  title: string
  start: Date
  minutes: number
  description?: string | null
  /** DTSTAMP: when this event's facts last changed (never "now", so a rewrite of the same facts is the same text). */
  stamp: Date
  /** SEQUENCE: rises each time the date or title moves (a trial's); 0 for a date that never moves. */
  sequence?: number
}

const CRLF = '\r\n'
/** RFC 5545 §3.1: a line is at most 75 octets, CRLF not counted. */
export const MAX_OCTETS = 75

/** TEXT escaping (RFC 5545 §3.3.11): backslash, semicolon, comma and newlines. Other control characters are dropped. */
export function escapeText(s: string): string {
  return s
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '')
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\n/g, '\\n')
}

const octets = (s: string) => Buffer.byteLength(s, 'utf8')

/**
 * One content line, folded: at most 75 octets per physical line, each continuation starting with
 * one space (which counts toward its 75). Splits between characters only, so a UTF-8 character
 * (an emoji's surrogate pair included) is never cut in two.
 */
export function foldLine(line: string): string {
  if (octets(line) <= MAX_OCTETS) return line
  const out: string[] = []
  let cur = ''
  let size = 0
  for (const ch of line) {
    const n = octets(ch)
    const limit = out.length === 0 ? MAX_OCTETS : MAX_OCTETS - 1
    if (size + n > limit) {
      out.push(cur)
      cur = ''
      size = 0
    }
    cur += ch
    size += n
  }
  out.push(cur)
  return out.map((part, i) => (i === 0 ? part : ` ${part}`)).join(CRLF)
}

/** 20270103T091500Z: always UTC. */
export function utcStamp(d: Date): string {
  if (Number.isNaN(d.getTime())) throw new Error('That date isn’t a real date.')
  return d.toISOString().replace(/\.\d{3}Z$/, 'Z').replace(/[-:]/g, '')
}

/** The UID: from the event's kind and id only, so it is the same on every rewrite. */
export function eventUid(kind: CalendarEvent['kind'], id: string): string {
  return `${kind}-${id.replace(/[^A-Za-z0-9_-]/g, '')}@markos`
}

function eventLines(e: CalendarEvent): string[] {
  const end = new Date(e.start.getTime() + e.minutes * 60_000)
  return [
    'BEGIN:VEVENT',
    `UID:${eventUid(e.kind, e.id)}`,
    `DTSTAMP:${utcStamp(e.stamp)}`,
    `SEQUENCE:${Math.max(0, Math.floor(e.sequence ?? 0))}`,
    `DTSTART:${utcStamp(e.start)}`,
    `DTEND:${utcStamp(end)}`,
    `SUMMARY:${escapeText(e.title)}`,
    ...(e.description ? [`DESCRIPTION:${escapeText(e.description)}`] : []),
    'END:VEVENT',
  ]
}

/** A whole calendar file: every line folded, every line ending in CRLF (the last one too). */
export function buildCalendar(events: CalendarEvent[]): string {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//MarkOS//Calendar files//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    ...events.flatMap(eventLines),
    'END:VCALENDAR',
  ]
  return lines.map(foldLine).join(CRLF) + CRLF
}
