import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { rerouteTask } from '@/lib/engine/execs/chief-of-staff'
import { dispatchTask, settleAsk } from '@/lib/engine/execs/tasks'
import { takesTasks, type TeamKey } from '@/lib/engine/schemas'
import { cancelJob, PausedError } from '@/lib/utils/jobs'
import { assertNotPaused } from '@/lib/company/controls'
import { nowIso } from '@/lib/utils/clock'
import { setStatus } from '@/lib/company/work'
import { isTaskSeat, taskSeats } from '@/lib/company/seats'

/** reroute (to another exec), retry (a failed task), or cancel. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const body = await req.json().catch(() => ({})) as { action?: string; exec?: string }
  try {
    if (body.action === 'reroute') {
      // Never the AI Engineer (7b-1, D93): it takes no ordinary task.
      if (!body.exec || !takesTasks(body.exec)) throw new Error('Pick an exec')
      // rerouteTask refuses a seat that isn't taking work, and a task that is already done.
      await rerouteTask(id, body.exec as TeamKey)
    } else if (body.action === 'retry') {
      await assertNotPaused()
      const { data: task } = await db().from('tasks').select('exec, status').eq('id', id).maybeSingle()
      if (!task) throw new Error('Task not found')
      // A retired seat (or one turned off) takes no work: give it to someone else instead.
      if (task.exec !== 'founder' && !isTaskSeat(await taskSeats(), task.exec as string)) throw new Error('That seat isn’t taking work. Give it to someone else.')
      const from = (['failed', 'cancelled', 'cannot_do'] as const).filter(s => s === task.status)
      if (from.length && await setStatus(id, from, 'queued', { by: 'retry', patch: { error_message: null, started_at: null, finished_at: null, cannot_do_reason: null } })) dispatchTask(id)
    } else if (body.action === 'done') {
      // The founder ticking off their own to-do.
      const { data: task } = await db().from('tasks').select('status').eq('id', id).eq('exec', 'founder').maybeSingle()
      if (task?.status === 'queued') await setStatus(id, 'queued', 'done', { by: 'founder_done', founderOnly: true, patch: { finished_at: nowIso() } })
    } else if (body.action === 'cancel') {
      cancelJob(`task:${id}`)
      if (await setStatus(id, ['queued', 'running', 'in_review', 'waiting'], 'cancelled', { by: 'cancel', patch: { finished_at: nowIso() } })) {
        // A cancelled last part still finishes the ask: its outcome is written.
        const { data: t } = await db().from('tasks').select('directive_id, root_id').eq('id', id).maybeSingle()
        if (t) await settleAsk(t as { directive_id: string | null; root_id: string | null })
      }
    } else {
      throw new Error('Unknown action')
    }
    return NextResponse.json({ ok: true })
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: err instanceof PausedError ? 423 : 400 })
  }
}
