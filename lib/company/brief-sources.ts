// Where a brief decision came from (Slice 5a-3, A13, D36). Pure.
//
// Every input line the morning brief reads gets an id: [R1] reports, [T1] tasks, [G1] goals,
// [F1] your own to-dos. The brief's decisions name the id they follow from, and code keeps a map
// from id to the row, so the card can say "From: Analytics' report on Acme" and link to it.
// The map also says which inputs were marked (a customer's words or pasted text): the clean
// decisions call is built only from unmarked ones, and keeps a decision only when its source is
// one of them.
import { hrefFor, askHref } from '@/lib/ui/route-map'
import { seatViewHref } from '@/lib/ui/seat-views'

export type SourceKind = 'report' | 'task' | 'goal' | 'todo'

/** What a decision row stores in `decisions.source`. */
export interface SourceRef {
  id: string
  kind: SourceKind
  /** The row it came from (a report, task or goal id), or null. */
  row: string | null
  /** The card's words after "From: ". */
  label: string
  /** The seat a report or task belongs to, for the link. */
  seat?: string | null
  /** The ask a task came from, for the link. */
  directive?: string | null
}

/** A map entry: the stored ref, plus whether the input was marked. Never stored. */
export interface BriefSource extends SourceRef { marked: boolean }
export type SourceMap = Record<string, BriefSource>

const PREFIX: Record<SourceKind, string> = { report: 'R', task: 'T', goal: 'G', todo: 'F' }

/** "[R1]", "R1", " r1 " -> "R1"; anything else -> null. */
export function parseSourceId(v: string | null | undefined): string | null {
  const m = typeof v === 'string' ? /^\s*\[?\s*([RTGF])(\d{1,3})\s*\]?\s*$/i.exec(v) : null
  return m ? `${m[1].toUpperCase()}${Number(m[2])}` : null
}

/** Builds ids in order, one counter per kind. */
export function sourceIds() {
  const n: Record<SourceKind, number> = { report: 0, task: 0, goal: 0, todo: 0 }
  const map: SourceMap = {}
  return {
    map,
    add(kind: SourceKind, s: Omit<BriefSource, 'id' | 'kind'>): string {
      const id = `${PREFIX[kind]}${++n[kind]}`
      map[id] = { id, kind, ...s }
      return id
    },
  }
}

/** The ref a decision row stores for a source id the model wrote, or null when it isn't in the map. */
export function refFor(map: SourceMap, raw: string | null | undefined, opts: { cleanOnly?: boolean } = {}): SourceRef | null {
  const id = parseSourceId(raw)
  const s = id ? map[id] : undefined
  if (!s || (opts.cleanOnly && s.marked)) return null
  const { marked: _marked, ...ref } = s
  void _marked
  return ref
}

/** A stored ref, validated; anything else reads as null. */
export function readSourceRef(v: unknown): SourceRef | null {
  const r = v as Partial<SourceRef> | null
  if (!r || typeof r !== 'object' || typeof r.id !== 'string' || typeof r.label !== 'string') return null
  if (!['report', 'task', 'goal', 'todo'].includes(String(r.kind))) return null
  return { id: r.id, kind: r.kind as SourceKind, row: typeof r.row === 'string' ? r.row : null, label: r.label, seat: r.seat ?? null, directive: r.directive ?? null }
}

/** Where "From: …" links: the report's seat room, the task's thread, the goals, or Today. */
export function sourceHref(r: SourceRef): string {
  if (r.kind === 'task' && r.directive) return askHref(r.directive)
  if ((r.kind === 'report' || r.kind === 'task') && r.seat) return seatViewHref(r.seat)
  if (r.kind === 'goal') return hrefFor('goals')
  return hrefFor('today')
}
