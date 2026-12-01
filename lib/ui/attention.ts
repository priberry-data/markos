// The attention meter's rule for the browser (Slice 4b-6): a minute counts only while the page is
// visible and the founder pressed a key or moved the pointer in the minute before. Pure, so a test
// can check it without a browser.

/** How often the page pings, and how recent the last key or pointer event must be. */
export const PING_MS = 60_000

export function shouldPing(s: { visible: boolean; lastInputMs: number | null; nowMs: number }): boolean {
  return s.visible && s.lastInputMs !== null && s.nowMs - s.lastInputMs <= PING_MS
}

/** Today's footer line, or null before the first minute. */
export function minutesTodayLine(n: number | undefined): string | null {
  if (!n || n < 1) return null
  return `${n} minute${n === 1 ? '' : 's'} here today`
}

/** Settings' line, or null with no minutes this week. */
export function minutesPerDayLine(n: number | null | undefined): string | null {
  if (n === null || n === undefined) return null
  return `This week: about ${n} minute${n === 1 ? '' : 's'} a day`
}
