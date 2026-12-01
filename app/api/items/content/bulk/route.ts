import { NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { nowIso, nowMs } from '@/lib/utils/clock'
import { batchWhy, batchable, checkView, codeFailedText, draftSeat, firstBlock, wordsOf } from '@/lib/company/checker'
import { isWorking, listSeatsNow } from '@/lib/company/seats'

/** Drafts a marked task kept (built from a customer's words or pasted text): never in Approve all. */
async function markedDrafts(rows: Array<{ id: string; source_key?: string | null }>): Promise<Set<string>> {
  const byTask = new Map<string, string[]>()
  for (const r of rows) {
    const m = /^task:([0-9a-f-]{36}):/i.exec(r.source_key ?? '')
    if (m) byTask.set(m[1], [...(byTask.get(m[1]) ?? []), r.id])
  }
  if (!byTask.size) return new Set()
  const { data } = await db().from('tasks').select('id').in('id', [...byTask.keys()]).eq('tainted', true)
  return new Set((data ?? []).flatMap(t => byTask.get(t.id as string) ?? []))
}

/**
 * Approve all the drafts the founder was looking at: `items` lists each card's id and version
 * (its updated_at, as the page showed it). A draft that changed since, or arrived since, is left
 * for them to see. Only a draft whose current check passed goes (Slice 5a-2, D39): one that is
 * flagged, not checked yet, failing code's checks, built from a customer's words or pasted text,
 * or that may already have gone out needs its own click. The response counts each skipped draft
 * with its reason. The counts come from the writes themselves.
 *
 * Review of 5a: the server decides from the stored words, never from a stored pass alone. Code's
 * blocking checks (a placeholder, a key, an X post over its length with its hashtags) run again
 * here; a draft written by a team member that is off now, or snoozed, is skipped like a flagged
 * one. `off` counts the drafts skipped only for an off team member, so the screen can say so.
 *
 * Review across products (5a-4): Approve all on screen sends each card's product with it, and
 * no top-level productId. Each draft is approved only within the product its card named.
 */
export async function POST(req: Request) {
  const { productId, items } = (await req.json().catch(() => ({}))) as { productId?: string; items?: Array<{ id?: unknown; version?: unknown; product?: unknown }> }
  if (!Array.isArray(items)) return NextResponse.json({ error: 'Reload the page and approve again: MarkOS approves only the versions on your screen.' }, { status: 409 })
  if (!productId && !items.every(i => typeof i?.product === 'string' && i.product)) return NextResponse.json({ error: 'productId is required' }, { status: 400 })
  const usable = items.filter(i => typeof i?.id === 'string' && typeof i?.version === 'string' && i.version)
  const shown = new Map(usable.map(i => [i.id as string, i.version as string]))
  const productOf = new Map(usable.map(i => [i.id as string, productId ?? (i.product as string)]))
  if (shown.size === 0) return NextResponse.json({ success: true, approved: 0, skipped: 0, changed: items.length })

  const { data: rows, error: readError } = await db().from('content_items').select('id, product_id, title, body, hashtags, platform, rejected_reason, checked, source_key, snoozed_until')
    .eq('status', 'draft').in('id', [...shown.keys()])
  // A draft counts only under the product its card named.
  const drafts = (rows ?? []).filter(d => d.product_id === productOf.get(d.id))
  if (readError) return NextResponse.json({ error: readError.message }, { status: 500 })
  const marked = await markedDrafts(drafts)
  const off = new Set((await listSeatsNow()).filter(s => !isWorking(s)).map(s => s.key))
  let approved = 0
  let skipped = 0
  let offSkipped = 0
  const reasons: Array<{ id: string; why: string }> = []
  const now = nowIso()
  for (const d of drafts) {
    const view = checkView(d.checked, wordsOf('post', d))
    const opts = {
      tainted: marked.has(d.id), mayHaveGoneOut: /may have gone out/i.test(d.rejected_reason ?? ''),
      seatOff: off.has(draftSeat(d.source_key)), snoozed: !!d.snoozed_until && Date.parse(d.snoozed_until) > nowMs(),
    }
    const block = firstBlock('post', d)
    if (block || !batchable(view, opts)) {
      skipped++
      if (!block && batchable(view, { ...opts, seatOff: false })) offSkipped++
      reasons.push({ id: d.id, why: block ? codeFailedText(block) : batchWhy(view, opts) ?? 'It needs its own click' })
      continue
    }
    const { data, error } = await db().from('content_items').update({ status: 'approved', approved_at: now, updated_at: now })
      .eq('id', d.id).eq('product_id', d.product_id).eq('status', 'draft').eq('updated_at', shown.get(d.id)!).select('id')
    if (error) return NextResponse.json({ error: error.message, approved }, { status: 500 })
    approved += data?.length ?? 0
  }
  // The hourly post check reads when the next post is due (Slice 4b-3).
  if (approved) { const { writeNextPost } = await import('@/lib/social/next-post'); await writeNextPost() }
  return NextResponse.json({ success: true, approved, skipped, off: offSkipped, reasons, changed: items.length - approved - skipped })
}
