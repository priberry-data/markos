// The one place MarkOS reads the time. Safety rules (approval expiry, the
// 12-hour send rule, Away after 3 days, the failed-night banner) all compare
// against this clock, so a test can move it 14 days ahead and prove that a
// machine left off for two weeks doesn't post a backlog when it wakes.
//
// lib/llm keeps its own few reads: it is frozen and only times its own calls.

let override: (() => number) | null = null

/** Milliseconds since the epoch. */
export function nowMs(): number {
  return override ? override() : Date.now()
}

export function now(): Date {
  return new Date(nowMs())
}

export function nowIso(): string {
  return now().toISOString()
}

/**
 * Tests only: pin the clock to a fixed time (a Date or ms), a function, or
 * back to real time with null. Refuses to work outside vitest so the app can
 * never run on a fake clock.
 */
export function setClockForTests(to: Date | number | (() => number) | null): void {
  if (!process.env.VITEST) throw new Error('setClockForTests is for tests only')
  if (to === null) override = null
  else if (typeof to === 'function') override = to
  else { const ms = typeof to === 'number' ? to : to.getTime(); override = () => ms }
}

/** The machine's time zone name, stored with any deadline the founder sets. */
export function localZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
}
