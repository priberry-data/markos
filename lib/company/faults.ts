// Whose fault a failure is (Slice 4a-2, FINAL A5). Pure: it looks at the error only.
//   provider  the AI wasn't reachable or refused: not running, signed out, out of plan, too slow,
//             too long for its window, or this computer's settings refused the call
//             (LocalOnlyRefused). Never counted against a seat.
//   model     the AI answered, but not in a usable shape (InvalidOutputError, or an empty answer).
//   seat      a task finished with nothing usable (D13). Counted by the seat breaker (4b-4).
//   cap       a limit was reached (CapReached).
//   stopped   you stopped it.
// Ollama's 15-minute time limit and its window refusals arrive as `bad_request` with a message
// (lib/llm/providers/ollama.ts), so the cause is matched by text; tests/company/faults.test.ts
// pins each string against that file, so a change there fails the build instead of going stale.
import { InvalidOutputError } from '@/lib/llm'
import { ProviderError } from '@/lib/llm/types'
import { CapReached } from './call'
import { LocalOnlyRefused } from './local'

export type Fault = 'provider' | 'model' | 'seat' | 'cap' | 'stopped'

/** The text Ollama's failures carry, from lib/llm/providers/ollama.ts. */
export const OLLAMA_TEXT = {
  timeout: 'took more than 15 minutes to answer',
  notRunning: 'Ollama isn’t running at',
  tooLong: 'tokens long: with room left for an answer',
  refusedLong: 'so Ollama refused it rather than cut it short',
  noRoom: 'The answer didn’t fit:',
  memory: 'doesn’t have enough memory for',
} as const

/** A task that ended failed because nothing usable came back (lib/company/work.ts, D13). */
export const NOTHING_USABLE = 'Nothing usable came back.'

export function faultOf(err: unknown): Fault | null {
  // Turn off (5a-5): a call refused because you turned its seat off is nobody's fault.
  if (err instanceof Error && err.name === 'SeatOff') return null
  if (err instanceof CapReached) return 'cap'
  if (err instanceof LocalOnlyRefused) return 'provider'
  if (err instanceof InvalidOutputError) return 'model'
  if (err instanceof ProviderError) {
    if (err.kind === 'aborted') return 'stopped'
    if (err.kind === 'empty') return 'model'
    return 'provider'
  }
  if (err instanceof Error && err.message === NOTHING_USABLE) return 'seat'
  return null
}

export const hhmm = (d: Date) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`

/**
 * One plain line for an AI that isn't answering, or null when the error isn't the AI's.
 * Used for the night's log, its banner and the brief.
 */
export function aiCauseOf(err: unknown): string | null {
  if (faultOf(err) !== 'provider') return null
  if (err instanceof LocalOnlyRefused) return err.message
  const e = err as ProviderError
  if (e.kind === 'usage_limit') return `Your Claude plan’s usage limit is reached${e.resetAt ? ` until ${hhmm(e.resetAt)}` : ''}`
  const m = e.message
  if (m.includes(OLLAMA_TEXT.notRunning)) return 'Ollama isn’t running on this computer'
  if (m.includes(OLLAMA_TEXT.timeout)) {
    const model = m.slice(0, m.indexOf(` ${OLLAMA_TEXT.timeout}`)).trim()
    return `A step took more than 15 minutes${model ? ` on ${model}` : ''}. Try a smaller model`
  }
  if (m.includes(OLLAMA_TEXT.tooLong) || m.includes(OLLAMA_TEXT.refusedLong) || m.includes(OLLAMA_TEXT.noRoom)) return 'Too long for this model’s window'
  if (m.includes(OLLAMA_TEXT.memory)) return 'This computer doesn’t have enough memory for this model. Try a smaller one'
  return m.split('\n')[0].slice(0, 200)
}
