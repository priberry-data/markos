// Onboarding's words and links (Slice 5b-3), pure: the client screens import them too.

/** The CLI's own command for scheduling the night (scripts/markos.mjs), the same on every OS. */
export const NIGHT_COMMAND = 'node scripts/markos.mjs night-shift'

export const SETUP_CARD = 'Finish setup: pick your first goal'

export function defaultGoal(name: string): string {
  return `Get the first 100 users for ${name}`
}

export function setupHref(productId: string): string {
  return `/onboarding?step=3&product=${encodeURIComponent(productId)}`
}


export interface StepRow { id: string; name: string; done: boolean }

/**
 * Which screen /onboarding shows. Every product done: Today. Otherwise the screen asked for, or
 * screen 3 for the first product that isn't done (screen 1 on a fresh install). Screen 3 with no
 * product to finish falls back to screen 2.
 */
export function onboardingStep(rows: StepRow[], step?: string, product?: string): { redirect: true } | { redirect: false; n: 1 | 2 | 3; target: StepRow | null } {
  if (rows.length > 0 && rows.every(r => r.done)) return { redirect: true }
  const unfinished = rows.filter(r => !r.done)
  const target = unfinished.find(r => r.id === product) ?? unfinished[0] ?? null
  let n: 1 | 2 | 3 = step === '1' ? 1 : step === '2' ? 2 : step === '3' ? 3 : target ? 3 : 1
  if (n === 3 && !target) n = 2
  return { redirect: false, n, target }
}
