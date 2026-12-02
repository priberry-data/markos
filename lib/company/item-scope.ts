// The item scope (Slice 3a-2): which seat run the calls in here belong to. executeTask runs a task
// inside it, so every attempt's llm_calls.run_id points at the task's seat run, nested calls that
// build their own context (the Data team's queries) included. On globalThis, so every module copy
// sees one store. Its own module since Slice 6a-2, with no imports beyond Node's, so the seat rule
// (./seat-of.ts seatOfCall) can read it and ./call.ts can use that rule without an import loop.
import { AsyncLocalStorage } from 'node:async_hooks'

export interface ItemScope { taskId: string | null; seat: string; runId: string }
const itemShared = globalThis as { __markosItemScopes?: AsyncLocalStorage<ItemScope> }
export const itemScopes = (itemShared.__markosItemScopes ??= new AsyncLocalStorage<ItemScope>())

export function withItem<T>(scope: ItemScope, fn: () => Promise<T>): Promise<T> {
  return itemScopes.run(scope, fn)
}

export function currentItem(): ItemScope | null {
  return itemScopes.getStore() ?? null
}
