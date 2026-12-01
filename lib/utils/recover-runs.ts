import { db } from '@/lib/db'
import { marketingRuns } from '@/lib/engine/runs'
import type { SweepReport } from '@/lib/company/leases'
import { nowIso } from '@/lib/utils/clock'

/**
 * Runs execute inside the MarkOS server process. If that process stops (the
 * window was closed, the Mac restarted), a run left mid-way would sit at
 * "running" forever. On startup, mark any such run as failed with a reason the
 * founder can act on. Runs paused for approval are left alone — they are
 * waiting for you, not for the process.
 */
export async function recoverInterruptedRuns() {
  const { data, error } = await marketingRuns(db()
    .from('agent_runs')
    .update({
      status: 'failed',
      error_message: 'Interrupted — MarkOS was closed while this run was in progress. Run it again.',
      completed_at: nowIso(),
      updated_at: nowIso(),
    })
    .eq('status', 'running'))
    .select('id')

  if (error) {
    console.error('[markos] could not recover interrupted runs:', error.message)
    return
  }
  if (data && data.length > 0) {
    console.warn(`[markos] marked ${data.length} interrupted run(s) as failed`)
  }
}

/**
 * The same for the executive team, at boot (Slice 4b-1): nothing is failed just because MarkOS
 * stopped. The lease sweep puts back what was cut off (a task in the queue, an ask routed again, a
 * night marked interrupted so it can be picked up), and leaves a second server's live work alone.
 * Rows from before 4b have no lease and count as cut off. A seat run whose work holds no live
 * lease is closed. A post cut off mid-send may or may not have gone out: never retried, back to
 * draft for the founder to check.
 */
export async function recoverInterruptedWork(): Promise<SweepReport | null> {
  const { sweepLeases, closeOrphanSeatRuns } = await import('@/lib/company/leases')
  let report: SweepReport | null = null
  try {
    report = await sweepLeases()
  } catch (err) {
    console.error('[markos] could not recover interrupted work:', (err as Error).message)
  }
  const orphans = await closeOrphanSeatRuns().catch(err => { console.error('[markos] could not close cut-off seat runs:', (err as Error).message); return 0 })
  if (orphans) console.warn(`[markos] closed ${orphans} cut-off seat run(s)`)
  const posts = await db().from('content_items').update({ status: 'draft', rejected_reason: 'MarkOS stopped while posting this — check whether it went out before approving it again.' })
    .eq('status', 'posting').select('id')
  if (posts.error) console.error('[markos] could not recover interrupted post(s):', posts.error.message)
  else if (posts.data?.length) console.warn(`[markos] recovered ${posts.data.length} interrupted post(s)`)
  // The outbox (Slice 4b-3): a post cut off while posting is unsure now, with its Needs-you item;
  // any other send still claimed after 10 minutes becomes unsure too. Nothing is sent again.
  const { noteUnsure, outboxSettleItem, sweepOutbox } = await import('@/lib/company/outbox')
  for (const p of posts.data ?? []) {
    const { data: open } = await db().from('outbox').select('key, detail').eq('kind', 'post').eq('item_id', p.id as string).eq('state', 'claimed')
    if (!open?.length) continue
    await outboxSettleItem('post', p.id as string, 'unsure')
    await noteUnsure('post', (open[0].detail as string | null) ?? null)
  }
  const unsure = await sweepOutbox().catch(err => { console.error('[markos] outbox sweep:', (err as Error).message); return 0 })
  if (unsure) console.warn(`[markos] ${unsure} send(s) may have gone out: marked unsure`)
  return report
}
