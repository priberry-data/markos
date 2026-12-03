import { db } from '@/lib/db'
import { OPEN_STATUSES, isOpen } from '@/lib/company/words'
import { HIRE_KEYS, SUPPORT_KEY, type ExecReport, type HireKey, type SupportKey } from '../schemas'
import { now as clockNow } from '@/lib/utils/clock'

// What each member of the team is doing right now — for their card on Home
// and their own page. Everything here is read from real records.

// 'gate' is the Checker (Slice 5a-2): a seat of its own, beside Myra, that runs as `director`.
// The seed seats, in Team's order. A role you add (6a, lib/company/templates.ts) is a seat too
// (SeatKey includes its key), but it exists only once you approved it: lists of hired seats are
// read from the seats table, never from this constant.
// Quality checks (qa) and Platform retired in 7a-1 (D86): like `ea` and `coo`, they are no longer seats
// on Team; their old rows read through lib/ui/seats.ts RETIRED_SEATS.
export const SEATS = ['chief_of_staff', 'gate', 'cmo', 'sales', 'cfo', 'data', 'cpo', 'cto', 'cx'] as const
export type SeatKey = (typeof SEATS)[number] | HireKey | SupportKey

export interface SeatStatus {
  seat: SeatKey
  state: 'working' | 'queued' | 'idle'
  now: string | null          // what it's doing this minute
  queued: number
  doneToday: number
  headline: string | null     // its latest report's one line
  headlineAt: string | null
}

export async function teamStatus(): Promise<Record<SeatKey, SeatStatus>> {
  const supabase = db()
  const today = clockNow(); today.setHours(0, 0, 0, 0)
  const [{ data: open }, { data: done }, { data: reports }, { data: night }] = await Promise.all([
    supabase.from('tasks').select('exec, task, status, started_at').in('status', [...OPEN_STATUSES]).neq('exec', 'founder'),
    supabase.from('tasks').select('exec').eq('status', 'done').gte('finished_at', today.toISOString()),
    supabase.from('exec_reports').select('exec, report, created_at').order('created_at', { ascending: false }).limit(200),
    supabase.from('nights').select('status, brief, log, started_at').order('started_at', { ascending: false }).limit(1).maybeSingle(),
  ])
  const out = {} as Record<SeatKey, SeatStatus>
  // Hired seats (6a-2) too: a key with no row simply reads idle, and only rows reach the roster.
  for (const seat of [...SEATS, ...HIRE_KEYS, SUPPORT_KEY] as SeatKey[]) {
    const mine = (open ?? []).filter(t => t.exec === seat)
    // Running or in its clean-up step: working now. Anything else open is waiting its turn.
    const running = mine.find(t => t.status === 'running' || t.status === 'in_review')
    const latest = (reports ?? []).find(r => r.exec === seat)
    out[seat] = {
      seat,
      state: running ? 'working' : mine.length ? 'queued' : 'idle',
      now: running ? String(running.task) : null,
      queued: mine.filter(t => isOpen(t.status as string) && t.status !== 'running' && t.status !== 'in_review').length,
      doneToday: (done ?? []).filter(t => t.exec === seat).length,
      headline: latest ? (latest.report as ExecReport).headline : null,
      headlineAt: latest ? String(latest.created_at) : null,
    }
  }
  // The Chief of Staff doesn't file exec reports; show its real work instead.
  const log = (night?.log ?? []) as Array<{ step: string }>
  if (night?.status === 'running') {
    out.chief_of_staff.state = 'working'
    out.chief_of_staff.now = `Running the night shift — ${log[log.length - 1]?.step ?? 'starting'}`
  }
  const brief = night?.brief as { headline?: string } | null
  if (brief?.headline) { out.chief_of_staff.headline = brief.headline; out.chief_of_staff.headlineAt = String(night!.started_at) }
  return out
}
