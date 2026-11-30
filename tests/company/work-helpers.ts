// Shared set-up for the Slice 3 work-item tests: test products, directives and task rows.
import { db } from '@/lib/db'

/** A directive row as the Ask bar would leave it (the founder typed it). */
export async function newDirective(text = 'TEST: an ask', extra: Record<string, unknown> = {}): Promise<string> {
  const { data, error } = await db().from('directives').insert({ text, status: 'routed', origin: 'founder', ...extra }).select('id').single()
  if (error) throw error
  return data.id as string
}

export async function newProduct(name: string, extra: Record<string, unknown> = {}): Promise<string> {
  const { data, error } = await db().from('products').insert({ name, url: '', night_enabled: false, ...extra }).select('id').single()
  if (error) throw error
  return data.id as string
}

/** A task row with a given status, inserted directly (tests only). */
export async function taskIn(status: string, row: Record<string, unknown>): Promise<string> {
  const { data, error } = await db().from('tasks').insert({ task: 'TEST: a task', origin: 'night', ...row, status }).select('id').single()
  if (error) throw error
  return data.id as string
}

export const status = async (id: string) => (await db().from('tasks').select('status').eq('id', id).single()).data!.status as string

export const TASK = {
  summary: 'Done.', deliverable: 'Done.', findings: [], content_drafts: [], pipeline_adds: [], numbers_needed: [], handoffs: [], open_questions: [],
}
