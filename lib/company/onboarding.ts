// Three-screen onboarding (Slice 5b-3, D50): Your AI, What are you building?, Your first goal.
//
// A product saved on screen 2 does nothing until screen 3: it is saved with nights off and no
// launch. "Work while I sleep" on screen 3 is the founder's click: it makes the goal active, turns
// nights on for the product, runs the 0-call page checks at once and, on a Claude plan or an API
// key, starts the existing launch. On a model on this computer it starts nothing until Run now.
// The server never schedules anything: install already did, and when the night isn't scheduled
// the page shows the one command to run (NIGHT_COMMAND).
import { db } from '@/lib/db'
import { CALLS, LOCAL_MINUTES_PER_CALL } from './planner'

export { NIGHT_COMMAND, SETUP_CARD, defaultGoal, setupHref } from './onboarding-text'

export interface SetupRow { id: string; name: string; done: boolean }

/** Done: the product has an active goal of its own, or a launch was ever started for it. */
export function isDone(p: { id: string }, activeGoalProducts: Set<string>, launched: Set<string>): boolean {
  return activeGoalProducts.has(p.id) || launched.has(p.id)
}

/** Every active product and whether its setup is done. No AI call, no write. */
export async function setupRows(): Promise<SetupRow[]> {
  const supabase = db()
  const [{ data: products, error }, { data: goals }, { data: launches }] = await Promise.all([
    supabase.from('products').select('id, name').eq('status', 'active').order('created_at'),
    supabase.from('goals').select('product_id').eq('status', 'active').not('product_id', 'is', null),
    supabase.from('agent_runs').select('product_id').eq('run_type', 'launch'),
  ])
  if (error) throw new Error(`Could not read products: ${error.message}`)
  const goalSet = new Set((goals ?? []).map(g => g.product_id as string))
  const launchSet = new Set((launches ?? []).map(r => r.product_id as string))
  return (products ?? []).map(p => ({ id: p.id as string, name: p.name as string, done: isDone({ id: p.id as string }, goalSet, launchSet) }))
}

/** How long a launch takes on a model on this computer, from its full-size Test (else the code bound). */
export function launchMinutes(testSecondsPerCall: number | null | undefined): number {
  const perCall = testSecondsPerCall && testSecondsPerCall > 0 ? testSecondsPerCall / 60 : LOCAL_MINUTES_PER_CALL
  return Math.max(1, Math.round(CALLS.marketing * perCall))
}

export type StartOutcome =
  | { launch: 'started' }
  | { launch: 'local'; minutes: number }
  | { launch: 'already' }
  | { launch: 'refused'; why: string }

export interface StartResult { checks: string; outcome: StartOutcome }

// One click at a time per product in this process: a double click or a second tab starts one launch.
const busy = (globalThis as { __markosSetupBusy?: Set<string> }).__markosSetupBusy ??= new Set<string>()

/** Who pays for the team's AI: a model here or on the network waits for Run now. */
export type Where = 'local' | 'network' | 'plan' | 'billed' | 'unknown'

/**
 * "Work while I sleep": the founder's click on screen 3. Writes the goal (unless the product
 * already has an active one) and turns nights on, runs the page checks (no AI call), then starts
 * the launch on a plan or key, or reports the minutes on a model here. Refusals (Paused, Marketing
 * off) come back as a line; the goal and nights stay set, since those were the click too.
 */
export async function workWhileISleep(productId: string, goalTitle: string, deps: {
  where: Where
  testSecondsPerCall?: number | null
  runChecks: (productId: string) => Promise<Array<{ ok: boolean }>>
  startLaunch: (productId: string) => Promise<string>
}): Promise<StartResult> {
  const title = goalTitle.replace(/\s+/g, ' ').trim().slice(0, 200)
  if (!title) throw new SetupError('Give the goal a name.')
  if (busy.has(productId)) throw new SetupError('Already starting. Give it a moment.')
  busy.add(productId)
  try {
    const supabase = db()
    const { data: product } = await supabase.from('products').select('id, name, url, status').eq('id', productId).maybeSingle()
    if (!product || product.status !== 'active') throw new SetupError('That product isn’t here any more.')
    const { data: goal } = await supabase.from('goals').select('id').eq('product_id', productId).eq('status', 'active').limit(1).maybeSingle()
    if (!goal) {
      const { error } = await supabase.from('goals').insert({ title, product_id: productId, status: 'active', source: 'founder', owner: 'cmo' })
      if (error) throw new Error(`Could not save the goal: ${error.message}`)
    }
    const { error: nightErr } = await supabase.from('products').update({ night_enabled: true }).eq('id', productId)
    if (nightErr) throw new Error(`Could not turn nights on: ${nightErr.message}`)

    // The first results, at once and with no AI call: the product's own pages, checked.
    let checks = 'No site to check yet.'
    if (product.url) {
      try {
        const got = await deps.runChecks(productId)
        const failing = got.filter(c => !c.ok).length
        checks = got.length ? `${got.length} pages checked${failing ? `, ${failing} failing` : ', all up'}` : 'No pages to check yet.'
      } catch (err) {
        checks = `The page checks didn’t run: ${(err as Error).message}`
      }
    }

    const { count: launches } = await supabase.from('agent_runs').select('id', { count: 'exact', head: true }).eq('product_id', productId).eq('run_type', 'launch')
    if (launches) return { checks, outcome: { launch: 'already' } }
    if (deps.where === 'local' || deps.where === 'network') return { checks, outcome: { launch: 'local', minutes: launchMinutes(deps.testSecondsPerCall) } }
    return { checks, outcome: await launchOnce(productId, deps.startLaunch) }
  } finally {
    busy.delete(productId)
  }
}

/** Run now, on a model on this computer: the founder's second click. Starts at most one launch. */
export async function runLaunchNow(productId: string, startLaunch: (productId: string) => Promise<string>): Promise<StartOutcome> {
  if (busy.has(productId)) throw new SetupError('Already starting. Give it a moment.')
  busy.add(productId)
  try {
    const { count } = await db().from('agent_runs').select('id', { count: 'exact', head: true }).eq('product_id', productId).eq('run_type', 'launch')
    if (count) return { launch: 'already' }
    return await launchOnce(productId, startLaunch)
  } finally {
    busy.delete(productId)
  }
}

async function launchOnce(productId: string, startLaunch: (productId: string) => Promise<string>): Promise<StartOutcome> {
  try {
    await startLaunch(productId)
    return { launch: 'started' }
  } catch (err) {
    return { launch: 'refused', why: (err as Error).message }
  }
}

export class SetupError extends Error { override name = 'SetupError' }

/** The first results Today shows before any night: each product's latest page checks, by code. */
export interface FirstResult { at: string; text: string }

export async function firstResults(): Promise<FirstResult[]> {
  const supabase = db()
  const { data: products } = await supabase.from('products').select('id, name').eq('status', 'active').order('created_at')
  const out: FirstResult[] = []
  for (const p of products ?? []) {
    const { data: last } = await supabase.from('qa_checks').select('checked_at').eq('product_id', p.id).order('checked_at', { ascending: false }).limit(1).maybeSingle()
    if (!last) continue
    // One batch: the checks saved by one insert share its time (a few seconds at most apart).
    const since = new Date(Date.parse(last.checked_at as string) - 5000).toISOString()
    const { data: rows } = await supabase.from('qa_checks').select('ok').eq('product_id', p.id).gte('checked_at', since)
    const n = rows?.length ?? 0
    const failing = (rows ?? []).filter(r => !r.ok).length
    out.push({ at: last.checked_at as string, text: `The Checker looked at ${n} live page${n === 1 ? '' : 's'} of ${p.name as string}: ${failing ? `${failing} failing` : 'all up'}. No AI was used.` })
  }
  return out
}
