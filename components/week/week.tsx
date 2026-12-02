import Link from 'next/link'
import type { Cut, WeekView } from '@/lib/company/week'
import { BY_CODE } from '@/lib/company/week'
import { CutButton, type CutAction } from './cut-button'
import { WEEK_HREF } from '@/lib/ui/palette'

// The Monday page's parts (Slice 5b-5). Server components: every line is a count made by code
// (lib/company/week.ts). `compact` is the version inside Today's Overnight region.

const card = 'rounded-2xl border border-mk-line bg-mk-card px-5 py-4'
const link = 'rounded text-sm font-medium text-mk-accent-soft underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-mk-accent'

const action = (c: Cut): CutAction => (c.kind === 'repeat' ? { kind: 'repeat', id: c.id } : c.kind === 'seat' ? { kind: 'seat', seat: c.seat, name: c.name } : { kind: 'product', id: c.id })

export function Cuts({ cuts, perDay }: { cuts: Cut[]; perDay: number | null }) {
  if (!cuts.length) return null
  return (
    <div className={`${card} space-y-3`} data-week-cuts>
      <h3 className="font-semibold text-mk-text">Myra suggests cutting</h3>
      <p className="text-sm text-mk-muted">MarkOS took you about {perDay} minutes a day this week. Each of these is your click; nothing changes until you press one.</p>
      <ul className="space-y-2">
        {cuts.map((c, i) => (
          <li key={i} className="flex flex-wrap items-center justify-between gap-3">
            <span className="min-w-0 text-mk-body">{c.text}</span>
            <CutButton cut={action(c)} />
          </li>
        ))}
      </ul>
    </div>
  )
}

function List({ title, items, empty }: { title: string; items: string[]; empty?: string }) {
  return (
    <div className={`${card} space-y-2`}>
      <h3 className="font-semibold text-mk-text">{title}</h3>
      {items.length ? <ul className="list-disc space-y-1 pl-5 text-mk-body">{items.map((t, i) => <li key={i}>{t}</li>)}</ul> : <p className="text-mk-body">{empty}</p>}
    </div>
  )
}

export function WeekSummary({ week, compact = false }: { week: WeekView; compact?: boolean }) {
  if (compact) {
    return (
      <div className="space-y-3" data-week-summary>
        <h3 className="font-semibold text-mk-text">Your week</h3>
        <ul className="list-disc space-y-1 pl-5 text-sm text-mk-body">{week.numbers.map((t, i) => <li key={i}>{t}</li>)}</ul>
        {week.exceptions.length > 0 && (
          <ul aria-label="Numbers past their watch-out line" className="list-disc space-y-1 pl-5 text-sm text-mk-body">{week.exceptions.map((t, i) => <li key={i}>{t}</li>)}</ul>
        )}
        <Cuts cuts={week.cuts} perDay={week.minutes.perDay} />
        <Link href={WEEK_HREF} className={link}>The whole week</Link>
      </div>
    )
  }
  return (
    <div className="space-y-4">
      <p className="text-sm text-mk-muted">{BY_CODE}</p>
      <Cuts cuts={week.cuts} perDay={week.minutes.perDay} />
      <List title="The week in numbers" items={[
        ...week.numbers,
        week.minutes.perDay === null ? 'Your time in MarkOS: not counted yet' : `Your time in MarkOS: about ${week.minutes.perDay} minutes a day`,
      ]} />
      <List title="AI calls by team member" items={week.spend.map(s => `${s.name}: ${s.line}`)} empty="No AI calls this week." />
      <List title="Goals" items={week.goals} empty="No active goals. Add one in Settings → Goals." />
      {week.exceptions.length > 0 && <List title="Numbers past their watch-out line" items={week.exceptions} />}
      <List title="How each team member did" items={[...(week.yourAi ? [week.yourAi] : []), ...week.health.map(h => `${h.name}: ${h.line}`)]} empty="No faults, trips, Couldn’t do it or flags this week." />
      <List title="What customers raised" items={week.customers ? [week.customers] : []} empty="No customer notes this week." />
      <div className={`${card} space-y-2`}>
        <h3 className="font-semibold text-mk-text">To solve</h3>
        {week.toSolve.length
          ? <ul className="space-y-1">{week.toSolve.map((t, i) => <li key={i}><Link href={t.href} className={link}>{t.text}</Link></li>)}</ul>
          : <p className="text-mk-body">Nothing open.</p>}
      </div>
      <p className="text-sm"><Link href="/team/cmo/weekly" className={link}>Marketing’s weekly review</Link></p>
    </div>
  )
}
