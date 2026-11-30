// The only way the company calls an AI: lib/llm's functions, each run under
// the caps in ./call. A test (tests/company/call.test.ts) fails if any file
// outside lib/llm and lib/company imports these from '@/lib/llm' directly.
import * as llm from '@/lib/llm'
import type { CallContext } from '@/lib/llm'
import { guarded } from './call'

export * from '@/lib/llm'

/** opts.deadlineMs: a shorter time limit than the provider's own (Settings → Test AI connection). */
export function generateText(ctx: CallContext, args: Parameters<typeof llm.generateText>[1], opts: { deadlineMs?: number } = {}) {
  return guarded(ctx, c => llm.generateText(c, args), opts)
}

export function generateObject<T>(ctx: CallContext, args: Parameters<typeof llm.generateObject<T>>[1]) {
  return guarded(ctx, c => llm.generateObject<T>(c, args))
}

export function researchThenShape<T>(ctx: CallContext, args: Parameters<typeof llm.researchThenShape<T>>[1]) {
  return guarded(ctx, c => llm.researchThenShape<T>(c, args))
}
