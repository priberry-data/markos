// Reports only when there is news (FINAL.md §1, §4 02:00). Code, not a model,
// decides whether anything changed for a seat since its last report: new
// commits, tasks finished or failed, issues opened or changed, new numbers,
// customer conversations, pipeline or outreach moves, drafts approved or
// posted. No news means no AI call, and the night logs it as done.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { db } from '@/lib/db'
import type { ExecKey } from '../schemas'

const run = promisify(execFile)

type Source = 'commits' | 'tasks' | 'issues' | 'metrics' | 'notes' | 'customers' | 'pipeline' | 'outreach' | 'content'

/** What each seat cares about. Its own tasks always count. */
export const NEWS_SOURCES: Record<ExecKey, Source[]> = {
  cto: ['commits', 'tasks', 'issues'],
  qa: ['tasks', 'issues', 'commits'],
  cpo: ['tasks', 'issues', 'notes', 'commits'],
  cmo: ['tasks', 'content', 'metrics', 'notes'],
  sales: ['tasks', 'pipeline', 'outreach'],
  cx: ['tasks', 'notes', 'customers'],
  data: ['tasks', 'metrics'],
  cfo: ['tasks', 'metrics', 'pipeline'],
  coo: ['tasks', 'issues', 'pipeline', 'content'],
  platform: ['tasks', 'commits'],
} as Record<ExecKey, Source[]>

async function commitsSince(paths: string[], since: Date): Promise<number> {
  let n = 0
  for (const p of paths) {
    if (!existsSync(join(p, '.git')) && !existsSync(p)) continue
    try {
      const { stdout } = await run('git', ['-C', p, 'log', `--since=${since.toISOString()}`, '--pretty=%h', '-n', '50'], { timeout: 20_000 })
      n += stdout.trim() ? stdout.trim().split('\n').length : 0
    } catch { /* not a git folder: no commits to count */ }
  }
  return n
}

/** How many changes of each kind this seat would hear about since `since`. Empty = no news. */
export async function newsFor(exec: ExecKey, productId: string | null, since: Date, repoPaths: string[]): Promise<Partial<Record<Source, number>>> {
  const iso = since.toISOString()
  // Rows of one table changed since `since`, for this product (or all, for the portfolio).
  const rows = async (table: string, column: string, ownTasks = false) => {
    let q = db().from(table).select('id', { count: 'exact', head: true }).gte(column, iso)
    if (productId) q = q.eq('product_id', productId)
    if (ownTasks) q = q.eq('exec', exec)
    return (await q).count ?? 0
  }
  const out: Partial<Record<Source, number>> = {}
  for (const src of NEWS_SOURCES[exec] ?? ['tasks']) {
    const n = src === 'commits' ? await commitsSince(repoPaths, since)
      : src === 'tasks' ? await rows('tasks', 'finished_at', exec !== 'coo')
      : src === 'issues' ? await rows('issues', 'updated_at')
      : src === 'metrics' ? await rows('metric_entries', 'created_at')
      : src === 'notes' ? await rows('customer_notes', 'created_at')
      : src === 'customers' ? await rows('customers', 'updated_at')
      : src === 'pipeline' ? await rows('pipeline', 'updated_at')
      : src === 'outreach' ? await rows('outreach_targets', 'updated_at')
      : await rows('content_items', 'updated_at')
    if (n > 0) out[src] = n
  }
  return out
}

export const hasNews = (news: Partial<Record<string, number>>) => Object.keys(news).length > 0

/** Should this seat write a report tonight? Always the first time; after that, only with news. */
export async function shouldReport(exec: ExecKey, productId: string | null, repoPaths: string[]): Promise<boolean> {
  const { lastReport } = await import('./context')
  const previous = await lastReport(exec, productId)
  if (!previous) return true
  return hasNews(await newsFor(exec, productId, previous.at, repoPaths))
}
