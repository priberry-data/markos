// The gaps ledger (Slice 3a-2): work nobody on the team can do yet. A row is written when an
// item ends Couldn't do it for want of a capability (writing code, access the team lacks) and,
// from 3a-3, when the router cuts off an unowned part of an ask. In 3a a gap is only recorded;
// Slice 3b turns each open one into a card in Needs you.
import { db } from '@/lib/db'
import { nowIso } from '@/lib/utils/clock'

export interface GapInput {
  directiveId: string | null
  taskId?: string | null
  capability: string
  why: string
  /** From marked work (a customer's words or pasted text): Slice 3b offers no one-click help for it. */
  tainted: boolean
}

export async function recordGap(g: GapInput): Promise<string> {
  const { data, error } = await db().from('gaps').insert({
    directive_id: g.directiveId,
    task_id: g.taskId ?? null,
    capability: g.capability.slice(0, 80),
    why: (g.why.trim() || 'No one on the team can do this yet.').slice(0, 1000),
    tainted: g.tainted,
    created_at: nowIso(),
  }).select('id').single()
  if (error) throw new Error(`Could not record what the team can't do: ${error.message}`)
  return data.id as string
}

/** The open gaps behind an ask (by its directive). */
export async function openGaps(directiveIds: string[]): Promise<Array<{ id: string; directive_id: string; task_id: string | null; capability: string; why: string }>> {
  if (!directiveIds.length) return []
  const { data, error } = await db().from('gaps').select('id, directive_id, task_id, capability, why')
    .in('directive_id', directiveIds).eq('state', 'open').order('created_at')
  if (error) throw new Error(`Could not read the gaps: ${error.message}`)
  return (data ?? []) as Array<{ id: string; directive_id: string; task_id: string | null; capability: string; why: string }>
}
