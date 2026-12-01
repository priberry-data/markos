// What happened on one ask (Slice 3b-3): its events in order, in plain words. "Why did it do
// that?" in one click: how your Chief of Staff read it, each AI call (seat, AI time, cost), each
// status change, each hand-off that wasn't passed on, and your own clicks. Read-only; no AI call.
// Events never hold pasted or customer text (lib/company/events.ts stores the placeholder), so
// these lines show it as the placeholder too; the ask's own text is shown in full above them.
import { db } from '@/lib/db'
import { statusWord, ITEM_STATUSES, type ItemStatus } from '@/lib/company/words'
import { costLabel, runTimeLabel, tagEventCalls } from './calls'
import { seatName } from './seats'

export interface AskEventLine {
  at: string
  /** The plain-words line. */
  text: string
}

interface EventRow { id: number; at: string; kind: string; seat: string | null; task_id: string | null; directive_id: string | null; data: Record<string, unknown> | null }

const who = (seat: string | null | undefined) => seatName(seat) ?? (seat === 'chief_of_staff' ? 'Chief of Staff' : 'MarkOS')
const str = (v: unknown) => (typeof v === 'string' ? v : '')
const names = (v: unknown) => (Array.isArray(v) ? v.map(x => who(String(x))) : [])

const OUTCOME: Record<string, string> = {
  stopped: 'you stopped it', 'cap:minutes': 'stopped at its time limit', 'cap:paused': 'stopped by Pause',
  'cap:attempts': 'didn’t work after 3 tries', error: 'didn’t work',
  seat_off: 'stopped: you turned its team member off',
}
const ANSWER: Record<string, string> = {
  approved: 'Approve', edited: 'your own version', not_now: 'Not now', declined: 'No', answered: 'your answer', keep: 'Keep it',
}
const DECISION: Record<string, string> = {
  brief: 'a decision', clarify: 'the question first', question: 'a question left open', gap: 'a part no one on the team can do',
}

/** One event in plain words. Pure. `cost`: a call's cost label, worked out by the reader. */
export function eventText(e: Pick<EventRow, 'kind' | 'seat' | 'data'>, cost: string | null = null): string {
  const d = e.data ?? {}
  switch (e.kind) {
    case 'action': {
      const action = str(d.action)
      const gaps = Array.isArray(d.gaps) ? d.gaps.length : 0
      const gapNote = gaps ? ` · ${gaps} part${gaps === 1 ? '' : 's'} no one on the team can do` : ''
      if (action === 'route') {
        const seats = names(d.seats)
        return `Your Chief of Staff passed it to ${seats.length ? seats.join(', ') : 'the team'}${d.records ? ', and answered part from MarkOS’s records' : ''}${gapNote}`
      }
      if (action === 'records') return 'Your Chief of Staff answered it from MarkOS’s records'
      if (action === 'clarify') return 'Your Chief of Staff asked you one question first'
      if (action === 'unowned') return 'Your Chief of Staff found no one on the team can do it'
      // A seat's own actions (Slice 5a-1): what its work kept, never its text.
      const seat = who(e.seat)
      if (action === 'createChild') return `${seat} passed a part on`
      if (action === 'postFinding') return `${seat} noted a finding`
      if (action === 'attachArtifact') {
        const artifact = str(d.artifact)
        return artifact === 'draft' ? `${seat} wrote a draft for Review` : artifact === 'pipeline' ? `${seat} added a name to the pipeline` : `${seat} attached the work`
      }
      if (action === 'submit') return `${seat} handed in the result`
      if (action === 'cannotDo') return `${seat} said it couldn’t be done`
      if (action === 'requestDecision') return `${seat} brought you a decision`
      return 'Your Chief of Staff couldn’t pass it on'
    }
    case 'call': {
      const tries = Number(d.tries ?? 0)
      const parts = [`${who(e.seat)} · an AI call${tries > 1 ? ` (${tries} tries)` : ''}`]
      const time = runTimeLabel(Number(d.run_ms ?? 0))
      if (time) parts.push(time)
      if (cost) parts.push(cost)
      const outcome = str(d.outcome)
      if (outcome && outcome !== 'ok') parts.push(OUTCOME[outcome] ?? 'didn’t work')
      return parts.join(' · ')
    }
    case 'status': {
      const to = str(d.to)
      const word = (ITEM_STATUSES as readonly string[]).includes(to) ? statusWord({ status: to as ItemStatus }).word : to
      return to === 'running' ? `${who(e.seat)} started` : `${who(e.seat)}: ${word}`
    }
    case 'note': {
      // A hand-off that wasn't passed on (3b-3 rows carry `to` and `task`; 3b-4 rows `seats` and `text`).
      if (d.about === 'refused' || typeof d.to === 'string') {
        const task = str(d.text) || str(d.task)
        return `Not passed on to ${names(d.seats).join(', ') || who(str(d.to))}${task ? `: “${task}”` : ''}${str(d.reason) ? ` (${str(d.reason)})` : ''}`
      }
      const text = str(d.text) || str(d.detail)
      const to = names(d.seats)
      switch (d.about) {
        case 'handoff': return `${who(e.seat)} passed on to ${to.join(', ') || 'the team'}${text ? `: “${text}”` : ''}`
        case 'done': return `${who(e.seat)} finished${text ? `: ${text}` : ''}`
        case 'move': return `${who(e.seat)} · ${text || 'took on work'}`
        default: return text ? `${who(e.seat)} · ${text}` : `${who(e.seat)} left a note`
      }
    }
    case 'founder': {
      const answer = ANSWER[str(d.answer)] ?? 'your answer'
      return `You said ${answer} to ${DECISION[str(d.decision)] ?? 'a decision'}`
    }
    default:
      return str(d.text) || str(d.detail) || 'Something happened'
  }
}

/**
 * Each ask's events, oldest first: rows stamped with the ask, or with one of its tasks (its
 * hand-offs included). `asks`: the ask ids and their task ids.
 */
export async function askEvents(asks: Array<{ id: string; taskIds: string[] }>): Promise<Map<string, AskEventLine[]>> {
  const out = new Map<string, AskEventLine[]>(asks.map(a => [a.id, []]))
  const askIds = asks.map(a => a.id)
  const taskIds = asks.flatMap(a => a.taskIds)
  if (!askIds.length) return out
  const ors = [`directive_id.in.(${askIds.join(',')})`, ...(taskIds.length ? [`task_id.in.(${taskIds.join(',')})`] : [])]
  const { data, error } = await db().from('run_events').select('id, at, kind, seat, task_id, directive_id, data')
    .or(ors.join(',')).order('at').order('id').limit(1000)
  if (error) throw new Error(`Could not read what happened: ${error.message}`)
  const askOfTask = new Map(asks.flatMap(a => a.taskIds.map(t => [t, a.id] as const)))
  for (const e of (data ?? []) as EventRow[]) {
    const ask = e.directive_id && out.has(e.directive_id) ? e.directive_id : e.task_id ? askOfTask.get(e.task_id) : undefined
    if (!ask) continue
    const cost = e.kind === 'call' ? costLabel(tagEventCalls([{ at: e.at, seat: e.seat, data: e.data }])) : null
    out.get(ask)!.push({ at: e.at, text: eventText(e, cost) })
  }
  return out
}
