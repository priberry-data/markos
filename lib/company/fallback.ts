// The night's fallback (Slice 4a-4, F1): when the Claude plan runs out at night, carry on with a
// model on this computer until 07:00. Off until the founder turns it on in Settings (the switch
// lives in ai-policy.json, ./privacy.ts, never in a backup). The scope itself, which sends every
// call to that model and refuses the web and files, is in ./llm.ts (withFallback).
//
// Only Ollama on this computer (./local.ts fallbackAllowed): never a billed key, never a model on
// another computer, never one of Ollama's cloud models. Work that needs the web or your files
// waits for your plan. Nights only: a night started in the day doesn't carry on.
import { parseRef } from '@/lib/llm/models'
import type { ModelRef } from '@/lib/llm/types'
import { listOllamaModels } from '@/lib/llm/providers/ollama'
import { confirmHere, fallbackAllowed, isOllamaCloud, probedRemote, whereItRuns } from './local'
import { aiPolicy } from './privacy'

/** The words for one fallback model, as labels show it. */
export const MADE_HERE = '· made on your computer’s model'
/** A step the fallback skips because it needs the web (D24). */
export const NEEDS_WEB = 'Needs the web: waits for your plan'
/** A task refused inside the fallback: back in the queue for the next night. */
export const NEEDS_WEB_OR_FILES = 'Needs the web or your files: waits for your plan'

/** The line a task's outcome and the brief add. */
export function madeOnLine(ref: Pick<ModelRef, 'model'>): string {
  return `Made on ${ref.model} on this computer because your Claude plan ran out`
}

/** The founder's saved choice, if the switch is on. */
export function fallbackChoice(): ModelRef | null {
  const f = aiPolicy().fallback
  return f?.on ? parseRef(f.model) : null
}

/** Why this model can't be the fallback, in plain words, or null when it can. */
export function whyNotFallback(ref: ModelRef): string | null {
  if (fallbackAllowed(ref)) return null
  if (ref.provider !== 'ollama' && ref.provider !== 'fake') return `${ref.model} isn’t an Ollama model on this computer`
  if (isOllamaCloud(ref.model)) return `${ref.model} is one of Ollama’s cloud models, not on this computer`
  if (probedRemote(ref.model)) return `${ref.model} runs on another computer through Ollama (one of Ollama’s cloud models), not on this one`
  return whereItRuns(ref) === 'network' ? 'Ollama is on another computer on your network, not this one' : 'Ollama isn’t on this computer'
}

export type FallbackReady = { ref: ModelRef; why?: undefined } | { ref?: undefined; why: string | null }

/**
 * At the moment the plan runs out: the model to carry on with, or why not. `why` is null when the
 * switch is off (the night stops as it always did); otherwise it is one line the stop message adds.
 */
export async function readyFallback(list: (base?: string) => Promise<string[]> = listOllamaModels): Promise<FallbackReady> {
  const ref = fallbackChoice()
  if (!ref) return { why: null }
  const not = whyNotFallback(ref)
  if (not) return { why: `Your computer’s model can’t carry on: ${not}.` }
  if (ref.provider === 'ollama') {
    try {
      const models = await list()
      if (!models.includes(ref.model) && !models.includes(`${ref.model}:latest`)) {
        return { why: `Your computer’s model can’t carry on: Ollama doesn’t have ${ref.model} any more.` }
      }
    } catch (err) {
      return { why: `Your computer’s model can’t carry on: ${(err as Error).message}` }
    }
    // Asked where it really runs (review 4a, S3): a cloud model under another name is refused,
    // and so is one Ollama can't answer for.
    const here = await confirmHere(ref)
    if (here) return { why: `Your computer’s model can’t carry on: ${here}.` }
  }
  return { ref }
}

/** The next 07:00 on this computer's clock, after `from`. */
export function nextMorning(from: Date, hour = 7): Date {
  const at = new Date(from)
  at.setHours(hour, 0, 0, 0)
  if (at.getTime() <= from.getTime()) at.setDate(at.getDate() + 1)
  return at
}
