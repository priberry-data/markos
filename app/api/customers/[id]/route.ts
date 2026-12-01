import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { nowIso } from '@/lib/utils/clock'
import { afterFounderEdit } from '@/lib/company/checker'

const EDITABLE = ['name', 'email', 'company', 'segment', 'notes', 'draft_subject', 'draft_body', 'draft_purpose'] as const

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const body = await req.json().catch(() => ({})) as Record<string, unknown>
  const patch: Record<string, unknown> = { updated_at: nowIso() }
  for (const k of EDITABLE) if (k in body) patch[k] = body[k] === '' ? null : body[k]
  const { error } = await db().from('customers').update(patch).eq('id', id)
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  // Your own words: code checks again, the Checker doesn't (Slice 5a-2, D39).
  if ('draft_subject' in body || 'draft_body' in body) await afterFounderEdit('customer', id)
  return NextResponse.json({ ok: true })
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  await db().from('customers').delete().eq('id', id)
  return NextResponse.json({ ok: true })
}
