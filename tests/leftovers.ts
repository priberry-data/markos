import { db } from '@/lib/db'

// Rows a night or a call writes with no product to delete them by: the Chief of Staff's brief
// run and its calls, the brief's notification, the call events. Mark before a test, clear after: everything newer than the mark.
// run_events go by id, since their `at` may follow a pinned clock.
export type Mark = { since: string; eventId: number }

export async function markLeftovers(): Promise<Mark> {
  const { data, error } = await db().from('run_events').select('id').order('id', { ascending: false }).limit(1)
  if (error) throw error
  return { since: new Date(Date.now() - 1000).toISOString(), eventId: Number(data?.[0]?.id ?? 0) }
}

export async function clearLeftovers(mark: Mark): Promise<void> {
  const steps = [
    db().from('run_events').delete().gt('id', mark.eventId),
    db().from('llm_calls').delete().gte('created_at', mark.since),
    db().from('notifications').delete().gte('created_at', mark.since),
    db().from('agent_runs').delete().is('product_id', null).gte('started_at', mark.since),
  ]
  for (const step of steps) { const { error } = await step; if (error) throw error }
}
