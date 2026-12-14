// A test-only reader for the calendar files MarkOS writes (Slice 7c-1): unfolds lines (CRLF then a
// space or a tab), splits each VEVENT into its properties and undoes TEXT escaping. It is strict on
// purpose: a bare LF, or a line that isn't NAME:VALUE, throws, so a test can't read past a broken file.

export interface ReadEvent { [name: string]: string }

export function unescapeText(s: string): string {
  return s.replace(/\\([\\;,nN])/g, (_, c: string) => (c === 'n' || c === 'N' ? '\n' : c))
}

export function readCalendar(text: string): { lines: string[]; events: ReadEvent[] } {
  if (/[^\r]\n/.test(text) || /\r(?!\n)/.test(text)) throw new Error('a line ends without CRLF')
  if (!text.endsWith('\r\n')) throw new Error('the last line has no CRLF')
  const physical = text.slice(0, -2).split('\r\n')
  const lines: string[] = []
  for (const p of physical) {
    if (p.startsWith(' ') || p.startsWith('\t')) {
      if (!lines.length) throw new Error('a continuation line comes first')
      lines[lines.length - 1] += p.slice(1)
    } else lines.push(p)
  }
  const events: ReadEvent[] = []
  let cur: ReadEvent | null = null
  for (const l of lines) {
    const i = l.indexOf(':')
    if (i <= 0) throw new Error(`not NAME:VALUE: ${l}`)
    const name = l.slice(0, i)
    const value = l.slice(i + 1)
    if (name === 'BEGIN' && value === 'VEVENT') { cur = {}; continue }
    if (name === 'END' && value === 'VEVENT') { if (!cur) throw new Error('END without BEGIN'); events.push(cur); cur = null; continue }
    if (cur) cur[name] = name === 'SUMMARY' || name === 'DESCRIPTION' ? unescapeText(value) : value
  }
  if (cur) throw new Error('an event is never closed')
  if (lines[0] !== 'BEGIN:VCALENDAR' || lines[lines.length - 1] !== 'END:VCALENDAR') throw new Error('not a calendar')
  return { lines, events }
}
