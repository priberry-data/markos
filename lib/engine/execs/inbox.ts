import { db } from '@/lib/db'
import { templateFor } from '@/lib/company/templates'
import { readSourceRef, sourceHref } from '@/lib/company/brief-sources'
import { NO_SEARCH_DETAIL } from '../agents/research'
import { chipDue, openDecisions, rankDecisions, withdrawLabel, type DecisionRow } from '@/lib/company/decisions'
import { calendarCanMake, engineerCanTry, gapFix, gapIdOf, gapOptions, gapsByIds, type GapRow } from '@/lib/company/gaps'
import { engineerReady } from '@/lib/company/seats'
import { changeCard } from '@/lib/ui/code-change'
import { settingsHref } from '@/lib/ui/settings'
import { askHref, hrefFor, nightHref } from '@/lib/ui/route-map'
import { hideSecrets } from '@/lib/company/secret-scan'
import { nowMs } from '@/lib/utils/clock'
import { windowsEngineerLabel } from '@/lib/ui/windows-label'

// Everything waiting for the founder, across every product, in one list —
// ordered by what unblocks the most. Each item says what it is, why it
// matters and where to act on it.

export interface InboxItem {
  key: string
  kind: 'goals' | 'decision' | 'code_change' | 'clarify' | 'question' | 'gap' | 'health' | 'hire' | 'trial' | 'scorecard' | 'memory' | 'warning' | 'profile' | 'strategy' | 'posts' | 'outreach' | 'pitches' | 'customer_emails' | 'todo' | 'bug' | 'setup'
  title: string
  detail: string
  product: { id: string; name: string } | null
  count: number
  href: string
  /** Decisions only: the seat that recommends, and what it recommends. */
  exec?: string
  recommendation?: string
  /** An ask waiting for your answer: its id, so the Ask bar can answer it. */
  directiveId?: string
  /** Decisions (brief, clarify, question): the row, and a clarify's or a seat decision's answers as buttons. */
  decisionId?: string
  options?: string[]
  /** A seat's decision (5a-1): the option it recommends, by its place. */
  recommendedIndex?: number | null
  /** A gap card: each option's key (gaps.ts GapAction), sent by its button instead of the index. */
  optionKeys?: string[]
  /** Built from a customer's words or pasted text: no one-click answer, only "write it in your words". */
  tainted?: boolean
  /** A gap card: the fix the owned part wrote, to copy (write_code only). */
  fix?: string
  /** A hire or trial card (6a-3): its lines, all code text (evidence, the words that move, the price; a trial's counts). */
  lines?: string[]
  /** A hire card for a planned role: no Approve. (None is planned since 7b-1.) */
  planned?: boolean
  /**
   * The AI Engineer's hire card (7b-1, D89): its five checks, each passed or with its plain reason.
   * Approve shows only when every one passed; the click checks them again on the server.
   */
  checks?: Array<{ label: string; ok: boolean; reason: string | null }>
  /** A hire card that waits for a trial place (D67): its button says Start. */
  start?: boolean
  /** One of the (at most) 3 decisions shown at the top; the rest wait under "(n) more waiting". */
  top?: boolean
  /** A health card (Slice 4b-4): the seat the seat breaker turned off, or null for the model card. */
  healthSeat?: string | null
  /** Slice 4b-5: the countdown chip, from day 4 of 7 ("Withdraws Fri 18 Dec"); kept: Keep it was used. */
  countdown?: { label: string; kept: boolean }
  /** A brief decision (5a-3): the input it follows from, as "From: <label>" linking to it. */
  source?: { label: string; href: string }
  /** An AI Engineer change's card (7b-2, D104): built from its code_changes row, with code's buttons. */
  change?: {
    id: string; buttons: Array<'start' | 'run_now' | 'stop' | 'see' | 'open_pr' | 'no' | 'start_again'>; source: string; quote: string | null
    /** 7b-3: the pull request's address on GitHub (built by code), when one is open. */
    link?: string | null
    /** 7b-3 (D98): the AI Engineer's note, shown marked when you tick "Include its note". */
    note?: string | null
    /** Review 7b-3, S4: Engineering's points, shown and sent with the note only when ticked. */
    points?: string[]
    /** Review 7b-3 (D96, D104): lines shown in red. */
    red?: string[]
    /** Review 7b-3, S1: Open pull request needs "I read it" typed first. */
    readIt?: boolean
    /** 7b-3: on a waiting card, the products with a code folder to pick from at Start (two or more). */
    products?: Array<{ id: string; name: string }>
    productId?: string | null
  }
  /** An unmarked write_code gap while the AI Engineer is ready (7b-2, D93): "Have the AI Engineer try it". */
  engineerGap?: string
  /** An unmarked calendar gap (7c-1, D106): "Make a calendar file", from words you type. */
  calendarGap?: string
  /**
   * What the team remembers (7c-4, D109): the card's version (Apply sends it back) and its changes,
   * each with the role, the line and where it came from. Code text and the lines you'd apply.
   */
  memory?: { version: string; changes: Array<{ kind: 'add' | 'remove'; seat: string; line: string; source: string; href: string | null; web: boolean }> }
}

/** Decisions shown at the top of Needs you; the rest wait under "(n) more waiting". */
export const TOP_DECISIONS = 3

/** A decision's key in Needs you: `decision:<decision id>`. */
export function decisionKey(decisionId: string): string {
  return `decision:${decisionId}`
}

/** The order decisions sit in: one-way doors first, then the oldest. */
export { rankDecisions } from '@/lib/company/decisions'

/** The warnings that show in Needs you until you press Got it (they used to sit in the bell). */
export const WARNING_TYPES = ['post_failed', 'approvals_expired', 'agent_error', 'send_unsure'] as const

/** Warnings older than this leave Needs you by themselves. At most MAX_WARNINGS show. */
export const WARNING_DAYS = 14
export const MAX_WARNINGS = 5
/** The data-connection card shows only after an ask for numbers in this many days. */
export const DATA_ASK_DAYS = 7

/** A notice's link, when it is a page of this app; else null. */
function localHref(url: unknown): string | null {
  return typeof url === 'string' && /^\/(?!\/)/.test(url) ? url : null
}

export async function inboxItems(): Promise<InboxItem[]> {
  const supabase = db()
  const [{ data: products }, decisions, { data: brains }, { data: drafts }, { data: outreach }, { data: pitches }, { data: custs }, { data: todos }, { data: bugs }] = await Promise.all([
    supabase.from('products').select('id, name, intake_status, repo_paths').eq('status', 'active').order('created_at'),
    openDecisions(),
    supabase.from('product_brains').select('product_id, strategy_status, unconfirmed:research->unconfirmed'),
    // A draft snoozed with S on Review (5a-4) leaves the count until its morning, as it leaves Review.
    supabase.from('content_items').select('product_id').eq('status', 'draft').or(`snoozed_until.is.null,snoozed_until.lte.${new Date(nowMs()).toISOString()}`),
    supabase.from('outreach_targets').select('product_id').eq('status', 'identified').or(`snoozed_until.is.null,snoozed_until.lte.${new Date(nowMs()).toISOString()}`),
    supabase.from('pipeline').select('product_id').eq('stage', 'identified').not('pitch_body', 'is', null),
    supabase.from('customers').select('product_id').not('draft_body', 'is', null),
    // A to-do you said Not now to stays hidden until its time (lib/company/work.ts snooze).
    supabase.from('tasks').select('id, task, due, product_id, directive_id').eq('exec', 'founder').eq('status', 'queued')
      .or(`snoozed_until.is.null,snoozed_until.lte.${new Date(nowMs()).toISOString()}`).order('due', { nullsFirst: false }),
    supabase.from('issues').select('product_id').eq('status', 'open').in('severity', ['critical', 'high']),
  ])
  const ps = products ?? []
  const byId = new Map(ps.map(p => [p.id as string, { id: p.id as string, name: p.name as string }]))
  const count = (rows: Array<{ product_id: unknown }> | null, id: string) => (rows ?? []).filter(r => r.product_id === id).length
  const items: InboxItem[] = []

  // Decisions (lib/company/decisions.ts): the brief's (at most 3 a day), the Chief of Staff's one
  // question before routing (its answers as buttons), and a question a finished ask left open.
  // Their state lives in the table, so an answered one is simply not here.
  // A gap card shows only while its gap is still open (lib/company/gaps.ts), with options fixed by
  // code; a marked one shows none of them.
  const gaps = new Map((await gapsByIds(decisions.filter(d => d.kind === 'gap').map(d => gapIdOf(d.key)).filter((x): x is string => !!x))).map(g => [g.id, g]))
  const shownGap = (d: DecisionRow): GapRow | null => {
    const g = d.kind === 'gap' ? gaps.get(gapIdOf(d.key) ?? '') : undefined
    return g && g.state === 'open' ? g : null
  }
  for (const [n, d] of rankDecisions(decisions.filter(d => d.kind !== 'gap' || shownGap(d))).entries()) {
    const common = {
      key: decisionKey(d.id), product: null, count: 1, exec: d.seat ?? undefined, decisionId: d.id, tainted: d.tainted, top: n < TOP_DECISIONS,
      ...(chipDue(d) && d.withdraw_at ? { countdown: { label: withdrawLabel(d.withdraw_at), kept: !!d.kept_at } } : {}),
    }
    const ask = d.directive_id ? askHref(d.directive_id) : hrefFor('asks')
    if (d.kind === 'brief') {
      const recommendation = (d.recommendation === null ? '' : d.options[d.recommendation] ?? '').trim()
      const src = readSourceRef(d.source)
      items.push({
        ...common, kind: 'decision', title: d.question, detail: recommendation ? `Recommended: ${recommendation}` : 'A question for you: answer it in your own words',
        href: d.night_id ? nightHref(d.night_id, 'brief') : hrefFor('today'), recommendation,
        ...(src ? { source: { label: src.label, href: sourceHref(src) } } : {}),
      })
    } else if (d.kind === 'clarify') {
      items.push({ ...common, kind: 'clarify', title: d.question || 'Your Chief of Staff needs one answer first', detail: 'Pick an answer, or write your own', href: ask, directiveId: d.directive_id ?? undefined, options: d.options })
    } else if (d.kind === 'question') {
      // A seat's decision (5a-1) brings its options and a recommendation; an open question has none.
      const recommendation = d.options.length && d.recommendation !== null ? (d.options[d.recommendation] ?? '').trim() : ''
      items.push({
        ...common, kind: 'question', title: d.question, href: ask, directiveId: d.directive_id ?? undefined,
        detail: d.options.length ? 'A decision from the team: pick one, write your own, or say No' : 'Your ask left this open. Answer it in your own words, or say No',
        ...(d.options.length ? { options: d.options, recommendation, recommendedIndex: d.recommendation } : {}),
      })
    } else if (d.kind === 'gap') {
      const g = shownGap(d)!
      const marked = d.tainted || g.tainted
      const fix = marked ? null : await gapFix(g)
      const opts = marked ? [] : gapOptions(g.capability, fix !== null)
      const tryable = g.capability === 'write_code' && !marked
      const engineerGap = engineerCanTry(g, {
        marked,
        engineerReady: tryable ? await engineerReady().catch(() => false) : false,
        started: tryable ? await import('@/lib/engineer/changes').then(m => m.liveChangeFor('gap', g.id)).catch(() => false) : false,
      })
      items.push({
        ...common, kind: 'gap', title: d.question, tainted: marked, href: ask, directiveId: d.directive_id ?? undefined,
        detail: marked ? 'Say how you want to handle it in your own words, or say No' : g.why,
        options: opts.map(o => o.label), optionKeys: opts.map(o => o.action), ...(fix ? { fix } : {}), ...(engineerGap ? { engineerGap: g.id } : {}),
        ...(calendarCanMake(g, { marked }) ? { calendarGap: g.id } : {}),
      })
    } else if (d.kind === 'hire') {
      // A hire proposal (6a-3, D62): code text only, with fixed buttons (Approve · Not now · No).
      const s = (d.source ?? {}) as { template?: string; evidence?: string; moves?: string[]; price?: { line?: string; measured?: string | null; runtime?: string | null }; after?: string }
      const t = templateFor(s.template)
      // A Start card's date is worked out now, from the trials as they stand (6a review), never stored.
      const freesOn = s.after ? await import('@/lib/company/hiring').then(h => h.trialPlaceFreesOn()).catch(() => null) : null
      const hireable = !!t && !t.planned
      const lines = [
        s.evidence ?? '',
        hireable ? `${t!.name}: ${t!.role}. It looks at: ${t!.looksAt} ${t!.never}` : t ? t.firstWeek : '',
        hireable ? `Its first week: ${t!.firstWeek}` : '',
        ...(s.moves ?? []),
        s.price?.line ?? '', s.price?.measured ?? '', s.price?.runtime ?? '',
        s.after ? `Two roles are on trial${freesOn ? `; a place frees about ${freesOn}` : ''}.` : '',
        hireable ? 'Every new role starts with a trial of 14 full nights. Custom roles are planned.' : '',
        // 7b-4 (D100): how it runs on Windows, in the same words everywhere it is offered.
        t?.key === 'ai_engineer' ? windowsEngineerLabel() ?? '' : '',
      ].filter(Boolean)
      // The AI Engineer's card carries its five checks (cached for a few minutes; never throws here).
      const checks = t?.key === 'ai_engineer'
        ? await import('@/lib/engineer/runtime-check').then(r => r.runtimeCheck()).then(c => c.lines.map(l => ({ label: l.label, ok: l.ok, reason: l.reason })))
          .catch(err => [{ label: 'The checks before it can join', ok: false, reason: `MarkOS couldn’t run them: ${(err as Error).message}` }])
        : undefined
      items.push({ ...common, kind: 'hire', title: d.question, detail: lines[0] ?? '', lines, href: hrefFor('team'), planned: !hireable, start: !!s.after, ...(checks ? { checks } : {}) })
    } else if (d.kind === 'trial') {
      // The day-14 card (6a-3, D66): Keep, Extend or Retire, with code's counts. No default.
      const s = (d.source ?? {}) as { counts?: { done: number; couldnt: number; approved: number; rejected: number; calls: number; usd: number }; extended?: boolean }
      const c = s.counts
      const lines = c ? [
        `${c.done} part${c.done === 1 ? '' : 's'} done, ${c.couldnt} couldn’t be done`,
        `Drafts: ${c.approved} approved, ${c.rejected} rejected`,
        `AI calls: ${c.calls}${c.usd ? ` · $${c.usd.toFixed(2)} API-equivalent` : ''}`,
        s.extended ? 'It was extended once already.' : 'Extend adds 7 more full nights, once.',
      ] : []
      items.push({ ...common, kind: 'trial', title: d.question, detail: lines[0] ?? '', lines, href: d.seat ? `/team/${d.seat}` : hrefFor('team') })
    } else if (d.kind === 'health') {
      // Slice 4b-4: a seat the seat breaker turned off, or a model whose answers weren't usable.
      // Its buttons are fixed by code (components/today/actions.tsx HealthActions).
      const seat = d.key.startsWith('health:seat:') ? d.seat : null
      items.push({
        ...common, kind: 'health', title: d.question, healthSeat: seat,
        detail: seat ? 'It’s off until you turn it back on. Turn it back on runs the Test on its AI first.' : 'No one on the team is blamed or turned off.',
        href: seat ? settingsHref('advanced') : settingsHref('your-ai'),
      })
    }
  }
  // The AI Engineer's changes (7b-2, D104): a card per change still waiting on you or running,
  // built from code_changes rows (no new decision kind). Code text only; the diff is never here.
  // 7b-3: a ready change offers Open pull request only while its product has write access, and an
  // opened one stays until GitHub says it was merged or closed (D114).
  const changes = await import('@/lib/engineer/changes').then(m => m.changesIn(['waiting', 'queued', 'running', 'ready', 'opening', 'opened', 'refused', 'failed', 'stale'])).catch(() => [])
  const { hasOutsideKey } = await import('@/lib/company/outside-keys')
  // 7b-3: a waiting card picks its product at Start when more than one has a code folder.
  const withCode = ps.filter(p => ((p.repo_paths ?? []) as string[]).length > 0).map(p => ({ id: p.id as string, name: p.name as string }))
  for (const c of changes) {
    const card = changeCard(c, { canOpen: !!c.product_id && hasOutsideKey(c.product_id, 'github_write') })
    items.push({
      key: `change:${c.id}`, kind: 'code_change', title: card.title, detail: card.lines[0] ?? '', lines: card.lines,
      product: c.product_id ? byId.get(c.product_id) ?? null : null, count: 1, href: `/team/ai_engineer/change/${c.id}`,
      change: {
        id: c.id, buttons: card.buttons, source: c.source, quote: card.quote, link: card.link, note: card.buttons.includes('open_pr') ? c.note : null,
        points: card.buttons.includes('open_pr') ? c.review?.points ?? [] : [], red: card.red, readIt: card.readIt,
        ...(c.state === 'waiting' && withCode.length > 1 ? { products: withCode, productId: c.product_id } : {}),
      },
    })
  }
  // Warnings that used to sit in the bell: a post that couldn't go out (or may have), approved
  // posts that expired, a run that failed. They stay until Got it.
  const { data: warnings } = await supabase.from('notifications').select('id, product_id, title, message, action_url')
    .eq('read', false).in('type', [...WARNING_TYPES]).gte('created_at', new Date(nowMs() - WARNING_DAYS * 86400_000).toISOString())
    .order('created_at', { ascending: false }).limit(MAX_WARNINGS)
  for (const w of warnings ?? []) {
    items.push({
      key: `warning-${w.id}`, kind: 'warning', title: String(w.title), detail: hideSecrets(String(w.message ?? '')) || 'Open it to see what happened',
      product: w.product_id ? byId.get(w.product_id as string) ?? null : null, count: 1, href: localHref(w.action_url) ?? hrefFor('drafts'),
    })
  }
  for (const t of todos ?? []) {
    items.push({ key: `todo-${t.id}`, kind: 'todo', title: t.task as string, detail: t.due ? `Due ${t.due}` : 'Your action item', product: t.product_id ? byId.get(t.product_id as string) ?? null : null, count: 1, href: t.directive_id ? askHref(t.directive_id as string) : hrefFor('today') })
  }
  for (const p of ps) {
    const prod = byId.get(p.id as string)!
    if (p.intake_status === 'draft') items.push({ key: `profile-${p.id}`, kind: 'profile', title: 'Confirm what the team read about this product', detail: 'Its profile is a draft until you confirm it', product: prod, count: 1, href: hrefFor('products') })
    const draft = (brains ?? []).find(b => b.product_id === p.id && b.strategy_status === 'draft')
    // Made without a web search (Slice 4a-6): the card says so.
    if (draft) items.push({ key: `strategy-${p.id}`, kind: 'strategy', title: 'Approve the marketing strategy', detail: draft.unconfirmed === true ? `Nothing gets written until you approve it. ${NO_SEARCH_DETAIL}.` : 'Nothing gets written until you approve it', product: prod, count: 1, href: hrefFor('strategy') })
    const n = {
      posts: count(drafts, p.id as string), outreach: count(outreach, p.id as string), pitches: count(pitches, p.id as string),
      customer_emails: count(custs, p.id as string), bug: count(bugs, p.id as string),
    }
    if (n.posts) items.push({ key: `posts-${p.id}`, kind: 'posts', title: `${n.posts} post${n.posts > 1 ? 's' : ''} to approve`, detail: 'Approving schedules them', product: prod, count: n.posts, href: hrefFor('drafts', { product: prod.id }) })
    if (n.outreach) items.push({ key: `outreach-${p.id}`, kind: 'outreach', title: `${n.outreach} outreach message${n.outreach > 1 ? 's' : ''} to review`, detail: 'Communities, creators, publications', product: prod, count: n.outreach, href: hrefFor('drafts', { tab: 'outreach', product: prod.id }) })
    if (n.pitches) items.push({ key: `pitches-${p.id}`, kind: 'pitches', title: `${n.pitches} pitch${n.pitches > 1 ? 'es' : ''} ready to send`, detail: 'From Sales — each with a source', product: prod, count: n.pitches, href: hrefFor('pipeline') })
    if (n.customer_emails) items.push({ key: `cx-${p.id}`, kind: 'customer_emails', title: `${n.customer_emails} customer email${n.customer_emails > 1 ? 's' : ''} drafted`, detail: 'From the Customer team', product: prod, count: n.customer_emails, href: hrefFor('customers') })
    if (n.bug) items.push({ key: `bug-${p.id}`, kind: 'bug', title: `${n.bug} serious bug${n.bug > 1 ? 's' : ''} open`, detail: 'Found by QA or customers', product: prod, count: n.bug, href: hrefFor('quality') })
  }
  // Goals the team is waiting on, and the data connection that turns "unknown" into numbers.
  const { data: goalRows } = await supabase.from('goals').select('status').in('status', ['proposed', 'active'])
  if ((goalRows ?? []).length && !(goalRows ?? []).some(g => g.status === 'active')) {
    items.push({ key: 'goals', kind: 'goals', title: 'Confirm what the company is working toward', detail: `${goalRows!.length} goals drafted from your docs — edit, then confirm`, product: null, count: 1, href: hrefFor('goals') })
  }
  // A setup card only when something asked for it (design §9): here, an ask of yours that went to
  // the Data seat in the last week while no product database is connected.
  const { dataConnections } = await import('./data-team')
  const unconnected = (await dataConnections()).filter(c => !c.connected)
  // Not now on the card hides it until its time.
  const { data: profile } = await supabase.from('profiles').select('setup_data_until').eq('id', 1).maybeSingle()
  const snoozed = profile?.setup_data_until ? Date.parse(profile.setup_data_until as string) > nowMs() : false
  if (!snoozed && unconnected.length === ps.length && ps.length > 0) {
    const { count: dataAsks } = await supabase.from('tasks').select('id', { count: 'exact', head: true })
      .eq('exec', 'data').not('directive_id', 'is', null).gte('created_at', new Date(nowMs() - DATA_ASK_DAYS * 86400_000).toISOString())
    if ((dataAsks ?? 0) > 0) {
      items.push({ key: 'setup-data', kind: 'setup', title: 'Connect a product database for real numbers', detail: 'You asked for numbers. Read-only, about 5 minutes; until then revenue, users and sign-ups stay “unknown”', product: null, count: 1, href: settingsHref('connections') })
    }
  }

  // The scorecard's draft (Slice 6a-5, D53): one card per product, Approve · No. Labels and lines
  // only (the model's few words and its numbers); nothing reruns until you approve.
  const [{ scorecardDrafts }, { WEEK_HREF }] = await Promise.all([import('@/lib/company/scorecard'), import('@/lib/ui/palette')])
  for (const sc of await scorecardDrafts().catch(() => [])) {
    const prod = byId.get(sc.productId)
    if (!prod) continue
    const line = (r: { label: string; weekly_target: number | null; watch_out: number | null }) =>
      `${r.label}${r.weekly_target !== null ? ` · target ${r.weekly_target}` : ''}${r.watch_out !== null ? ` · watch-out line ${r.watch_out}` : ''}`
    items.push({
      key: `scorecard-${sc.productId}`, kind: 'scorecard', title: `Analytics suggests ${sc.rows.length} number${sc.rows.length === 1 ? '' : 's'} to watch each week`,
      detail: 'Approve and they rerun on full nights with no AI call; any past its watch-out line shows on the Monday page.',
      lines: sc.rows.map(line), product: prod, count: 1, href: WEEK_HREF,
    })
  }

  // What the team remembers (7c-4, D109): at most one card, Apply · Not now, listing every change
  // it would make. Nothing changes until you apply it.
  const { memoryCard, memoryCardTitle } = await import('@/lib/company/memory')
  const mem = await memoryCard().catch(() => null)
  if (mem) {
    const { seatName } = await import('@/lib/ui/seats')
    items.push({
      key: `memory:${mem.proposalId}`, kind: 'memory', title: memoryCardTitle(mem.changes.length),
      detail: 'Nothing changes until you apply them. Each line shows where it came from.', product: null, count: 1, href: hrefFor('team'),
      memory: {
        version: mem.version,
        changes: mem.changes.map(c => ({ kind: c.kind, seat: seatName(c.seat) ?? c.seat, line: c.line, source: c.source.label, href: c.source.href, web: c.source.web })),
      },
    })
  }

  // A product saved on onboarding's screen 2 and never given a goal (Slice 5b-3): one card each,
  // which opens screen 3. It has no Not now: the product does nothing until it is done.
  const { setupRows, setupHref, SETUP_CARD } = await import('@/lib/company/onboarding')
  for (const p of (await setupRows().catch(() => [])).filter(r => !r.done)) {
    items.push({ key: `setup-goal:${p.id}`, kind: 'setup', title: SETUP_CARD, detail: `${p.name} does nothing until it has a goal`, product: { id: p.id, name: p.name }, count: 1, href: setupHref(p.id) })
  }

  const order: InboxItem['kind'][] = ['goals', 'decision', 'warning', 'strategy', 'scorecard', 'memory', 'todo', 'profile', 'bug', 'setup', 'pitches', 'customer_emails', 'posts', 'outreach']
  // Every decision kind shares one place, so their own ranking (rankDecisions) stands.
  const rank = (k: InboxItem['kind']) => order.indexOf(k === 'clarify' || k === 'question' || k === 'gap' || k === 'health' || k === 'hire' || k === 'trial' || k === 'code_change' ? 'decision' : k)
  return items.sort((a, b) => rank(a.kind) - rank(b.kind))
}
