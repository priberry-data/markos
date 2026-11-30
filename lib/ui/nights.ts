// Reads for Today and What happened: nights, and what each one did, from the database.
import { cache } from 'react'
import { db } from '@/lib/db'
import { marketingRuns } from '@/lib/engine/runs'
import type { MorningBrief } from '@/lib/engine/schemas'
import type { Analytics } from '@/lib/engine/execs/analytics'
import { nowIso } from '@/lib/utils/clock'
import { CALL_COLS, tagCalls, type CallRow } from './calls'
import { nightRows, type NightInfo, type NightRow, type NightTask } from './what-happened'

export interface Night extends NightInfo {
  brief: MorningBrief | null
  analytics: { portfolio?: Analytics } | null
}

const NIGHT_COLS = 'id, status, trigger, started_at, finished_at, log, brief, analytics, paused_reason, error_message'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const runningNight = cache(async (): Promise<Night | null> => {
  const { data } = await db().from('nights').select(NIGHT_COLS).eq('status', 'running')
    .order('started_at', { ascending: false }).limit(1).maybeSingle()
  return (data as Night | null) ?? null
})

/** The latest night that has ended (completed, partial, failed or cancelled). */
export const lastFinishedNight = cache(async (): Promise<Night | null> => {
  const { data } = await db().from('nights').select(NIGHT_COLS).neq('status', 'running')
    .order('started_at', { ascending: false }).limit(1).maybeSingle()
  return (data as Night | null) ?? null
})

export async function readNight(id: string): Promise<Night | null> {
  if (!UUID.test(id)) return null
  const { data } = await db().from('nights').select(NIGHT_COLS).eq('id', id).maybeSingle()
  return (data as Night | null) ?? null
}

export interface NightListItem { id: string; status: string; trigger: string; started_at: string }

export async function recentNights(limit = 14): Promise<NightListItem[]> {
  const { data } = await db().from('nights').select('id, status, trigger, started_at')
    .order('started_at', { ascending: false }).limit(limit)
  return (data ?? []) as NightListItem[]
}

/** The AI calls made while this night ran (to now, if it's still running). */
export async function nightCalls(n: Pick<NightInfo, 'started_at' | 'finished_at'>): Promise<CallRow[]> {
  const { data } = await db().from('llm_calls').select(CALL_COLS)
    .gte('created_at', n.started_at).lte('created_at', n.finished_at ?? nowIso())
    .order('created_at').limit(2000)
  return tagCalls(data as Parameters<typeof tagCalls>[0])
}

/** One night's rows for What happened, with the calls they were counted from. */
export async function nightDetail(n: Night): Promise<{ rows: NightRow[]; calls: CallRow[] }> {
  const supabase = db()
  const until = n.finished_at ?? nowIso()
  const [calls, { data: tasks }, { data: reports }, { data: runs }] = await Promise.all([
    nightCalls(n),
    supabase.from('tasks').select('id, exec, directive_id, task, tainted, started_at').eq('night_id', n.id).order('started_at'),
    supabase.from('exec_reports').select('exec, created_at').eq('night_id', n.id),
    marketingRuns(supabase.from('agent_runs').select('run_type, started_at')).gte('started_at', n.started_at).lte('started_at', until),
  ])
  return {
    rows: nightRows(n, calls, (tasks ?? []) as NightTask[], (reports ?? []) as Array<{ exec: string; created_at: string }>, (runs ?? []) as Array<{ run_type: string; started_at: string }>),
    calls,
  }
}
