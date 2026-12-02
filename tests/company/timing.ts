// Time limits for the "stays linear" tests. A quadratic pattern takes tens of seconds at 256 KB, so a
// limit a few times wider still catches it. GitHub's Intel Mac runners are several times slower than a
// laptop (Slice 6b CI: 2.2 s against a 1 s limit), so CI gets four times the room; local runs keep the
// tight limit.
export const SLOW_RUNNER = process.env.CI ? 4 : 1
export const budget = (ms: number) => ms * SLOW_RUNNER
