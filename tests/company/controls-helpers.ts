import { db } from '@/lib/db'
import { setClockForTests } from '@/lib/utils/clock'
import { setPausedFlag } from '@/lib/utils/jobs'

/** Back to no Pause, no Away, no visits, no held-sends cards, real time. Tests share one database. */
export async function resetControls() {
  setClockForTests(null)
  setPausedFlag(false)
  await db().from('company_controls').upsert({ id: 1, paused_at: null, away_until: null, away_auto_since: null, updated_at: null })
  await db().from('founder_events').delete().not('id', 'is', null)
  await db().from('notifications').delete().in('type', ['held_sends', 'approvals_expired'])
}
