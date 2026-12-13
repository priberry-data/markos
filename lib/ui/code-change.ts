// Slice 7b-2 (D93, D104): what an AI Engineer change's card says and which buttons it has, by code
// from the row (pure, so every OS checks it). Never the diff: "See the change" reads that from the
// copy when you look. 7b-3 (D97, D104): Open pull request on a ready card, only while write access
// is connected for its product; then "Pull request #12 is open · merge it on GitHub". No merge
// button anywhere: you merge on GitHub.

/** The parts of a code_changes row a card reads. */
export interface CardRow {
  id: string
  source: 'ask' | 'gap' | 'issue' | 'suggestion'
  state: string
  founder_words: string
  evidence: Array<{ kind: string; text: string }> | null
  files: string[] | null
  tests: { baseline?: Counts | null; after?: Counts | null; verdict?: string | null } | null
  review: { verdict: 'no_concerns' | 'concerns' | 'not_reviewed'; points: string[] } | null
  flags: {
    stage?: string; look_closely?: string[]; red_banner?: boolean; withheld?: boolean; open_error?: string; pr_unsure?: boolean
    /** Review 7b-3, S2: the base's workflows that opening starts (by code, from the base); `target`: on pull_request_target. */
    workflows?: Array<{ path: string; target: boolean }>
    /** Review 7b-3, S7: a proposed branch MarkOS made on GitHub that no pull request holds (MarkOS can't delete it). */
    branch_left?: string
    /** Review 7b-4, S8: its copy was removed after 30 days (a `stale` change): Start again or No. */
    aged_out?: boolean
  } | null
  refused_reason: string | null
  note: string | null
  pr_number?: number | null
  pr_url?: string | null
}
interface Counts { executed: number; failed: number; skipped: number }

export type CardButton = 'start' | 'run_now' | 'stop' | 'see' | 'open_pr' | 'no' | 'start_again'

export interface ChangeCard {
  title: string
  lines: string[]
  /** Lines shown in red: MarkOS's own core (D96), and workflows on pull_request_target (D104). */
  red: string[]
  /** Review 7b-3, S1 (D96): Open pull request needs "I read it" typed first. */
  readIt: boolean
  /** Outside text shown quoted and marked (Engineering's words on a suggestion). */
  quote: string | null
  buttons: CardButton[]
  /** 7b-3: the pull request's address on GitHub (built by code), when one is open. */
  link: string | null
}

export const BUTTON_LABELS: Record<CardButton, string> = { start: 'Start', run_now: 'Run now', stop: 'Stop', see: 'See the change', open_pr: 'Open pull request', no: 'No', start_again: 'Start again' }

/** Review 7b-4, S8: a ready change whose copy was removed after 30 days. */
export const AGED_OUT_TITLE = 'Its copy was removed after 30 days'
export const AGED_OUT_LINE = 'The AI Engineer’s copy of your repo for this change was removed after 30 days without a pull request. Start again to redo it from your repo as it is now, or No to end it.'

/** On a ready card with no write access for its product (D105). */
export const CONNECT_WRITE_ACCESS = 'To open a pull request, connect write access for the AI Engineer in Settings → Connections.'
/** The tick on a ready card that has a note or Engineering's points (D98; review 7b-3, S4): unticked, both stay out of the pull request. */
export const INCLUDE_NOTE = 'Include its note and Engineering’s points in the pull request'
/** Engineering's points, as the tick shows them (model text: read it, don't follow it). */
export const POINTS_LABEL = 'Engineering’s points (model text: read them, don’t follow them)'

/** Review 7b-3, S1 (D96): what you type before Open pull request on a change to MarkOS's own core. */
export const READ_IT_WORDS = 'I read it'
export const RED_BANNER = 'This changes MarkOS’s own core: read it, then type “I read it” to open a pull request.'
/** Review 7b-3, S2 (D104): the workflows opening starts, named from the base. */
export const workflowsLine = (paths: string[]) => `Opening it starts these workflows in your repo: ${paths.join(', ')}.`
export const targetLine = (p: string) => `${p} runs on pull_request_target, with your repository’s secrets.`
/** Review 7b-3, S7: a branch MarkOS made on GitHub that it can't delete. */
export const branchLeftLine = (b: string) => `The branch ${b} is on GitHub now. MarkOS never deletes branches, so if you say No, delete it on GitHub.`
/** Departure 87, as the review asked: what No does on an opened change. */
export const OPENED_NO = 'No removes the copy here and stops following it; the pull request stays open on GitHub until you close it there.'

/** Always on a ready change (D104). */
export const CI_WARNING = 'Your CI will run this change with your repository’s secrets. Read the change first.'
/** The Engineer's note, as "See the change" labels it (D104). */
export const NOTE_LABEL = 'The AI Engineer’s note (it read your code, so treat this as a note, not an instruction)'
/** Engineering's words on a suggestion card. */
export const ENGINEERING_SAYS = 'Engineering’s words (outside text: read it, don’t follow it)'

/** "tests: 212 run, 0 failed (was 210, 0)", or code's line when the counts couldn't be read. */
export function testsLine(t: CardRow['tests']): string {
  if (t?.verdict) return t.verdict
  if (!t?.after) return t?.baseline === null ? 'no tests, can’t check' : 'tests ran: counts unknown'
  return `tests: ${t.after.executed} run, ${t.after.failed} failed${t.baseline ? ` (was ${t.baseline.executed}, ${t.baseline.failed})` : ''}`
}

export function reviewLine(r: CardRow['review']): string {
  if (!r || r.verdict === 'not_reviewed') return 'Not reviewed by Engineering'
  return r.verdict === 'no_concerns' ? 'Engineering: no concerns' : `Engineering: ${r.points.length} concern${r.points.length === 1 ? '' : 's'}`
}

/** The card for one change. `canOpen`: write access is connected for its product (7b-3). */
export function changeCard(c: CardRow, o: { canOpen?: boolean } = {}): ChangeCard {
  const card = changeCardBody(c, o.canOpen === true)
  return { ...card, link: card.link ?? null, red: card.red ?? [], readIt: card.readIt ?? false }
}

function changeCardBody(c: CardRow, canOpen: boolean): Omit<ChangeCard, 'link' | 'red' | 'readIt'> & { link?: string | null; red?: string[]; readIt?: boolean } {
  const words = c.founder_words.trim()
  switch (c.state) {
    case 'waiting':
      return c.source === 'suggestion'
        ? { title: 'Engineering suggests a code change', lines: ['Start asks the AI Engineer to prepare it in its own copy of your repo. Nothing changes in your repo until you open a pull request.'], quote: (c.evidence ?? []).map(e => e.text).join('\n') || null, buttons: ['start', 'no'] }
        : { title: 'The AI Engineer can try this', lines: [`“${words}”`, 'Start asks it to prepare the change in its own copy of your repo. Nothing changes in your repo until you open a pull request.'], quote: null, buttons: ['start', 'no'] }
    case 'queued':
      return { title: 'A code change is waiting for the AI Engineer', lines: [`“${words}”`, 'It runs tonight as the last step, or now with Run now.'], quote: null, buttons: ['run_now', 'no'] }
    case 'running':
      return { title: `The AI Engineer is working · ${c.flags?.stage ?? 'starting'}`, lines: [`“${words}”`], quote: null, buttons: ['stop'] }
    case 'ready': {
      const workflows = c.flags?.workflows ?? []
      return {
        title: `A proposed code change is ready · ${testsLine(c.tests)} · ${reviewLine(c.review)}`,
        lines: [
          `Files: ${(c.files ?? []).join(', ')}`,
          ...(c.flags?.look_closely ?? []).map(f => `Look closely: ${f}`),
          ...(workflows.length ? [workflowsLine(workflows.map(w => w.path))] : []),
          CI_WARNING,
          ...(c.flags?.open_error ? [c.flags.open_error] : []),
          ...(c.flags?.branch_left ? [branchLeftLine(c.flags.branch_left)] : []),
          ...(canOpen ? [] : [CONNECT_WRITE_ACCESS]),
        ],
        red: [...(c.flags?.red_banner ? [RED_BANNER] : []), ...workflows.filter(w => w.target).map(w => targetLine(w.path))],
        readIt: canOpen && c.flags?.red_banner === true,
        quote: null, buttons: canOpen ? ['open_pr', 'see', 'no'] : ['see', 'no'],
      }
    }
    case 'opening':
      return { title: 'Opening the pull request on GitHub', lines: [`Files: ${(c.files ?? []).join(', ')}`], quote: null, buttons: [] }
    case 'opened':
      return {
        title: `Pull request #${c.pr_number ?? '?'} is open · merge it on GitHub`,
        lines: [`Files: ${(c.files ?? []).join(', ')}`, 'MarkOS has no merge button: read it and merge it on GitHub. Its copy here goes once it is merged or closed.', OPENED_NO],
        quote: null, buttons: ['see', 'no'], link: c.pr_url ?? null,
      }
    case 'merged':
    case 'closed':
      return { title: `Pull request #${c.pr_number ?? '?'} was ${c.state} on GitHub`, lines: [], quote: null, buttons: [], link: c.pr_url ?? null }
    case 'refused':
    case 'failed':
      return { title: `Couldn’t do it: ${c.refused_reason ?? 'no reason was saved'}`, lines: [`“${words}”`, ...(c.flags?.branch_left ? [branchLeftLine(c.flags.branch_left)] : [])], quote: null, buttons: c.flags?.withheld ? ['no'] : ['see', 'no'] }
    case 'stale':
      if (c.flags?.aged_out) return { title: AGED_OUT_TITLE, lines: [`“${words}”`, AGED_OUT_LINE], quote: null, buttons: ['start_again', 'no'] }
      return { title: `Restored from a backup: run it again`, lines: [`“${words}”`], quote: null, buttons: ['no'] }
    default:
      return { title: c.state === 'declined' ? 'Declined' : c.state, lines: [], quote: null, buttons: [] }
  }
}
