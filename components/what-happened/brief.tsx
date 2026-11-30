import { AlertTriangle } from 'lucide-react'
import { seatName } from '@/lib/ui/seats'
import type { MorningBrief } from '@/lib/engine/schemas'
import type { Analytics } from '@/lib/engine/execs/analytics'

// The full morning brief and the scoreboard behind it (moved here from the old brief page).

const label = 'text-sm font-medium text-mk-text'
const inset = 'rounded-xl border border-mk-line bg-mk-bg'

function Tag({ children, tone }: { children: React.ReactNode; tone: 'ok' | 'warn' | 'bad' | 'plain' }) {
  const dot = { ok: 'bg-mk-ok', warn: 'bg-mk-warn', bad: 'bg-mk-bad', plain: 'bg-mk-muted' }[tone]
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-mk-line/60 px-2 py-0.5 text-xs text-mk-text">
      <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${dot}`} />{children}
    </span>
  )
}

const MOVE: Record<string, { text: string; tone: 'ok' | 'warn' | 'plain' }> = {
  team_doing_it: { text: 'Team is on it', tone: 'ok' },
  needs_your_ok: { text: 'Needs your OK', tone: 'warn' },
}
const PRODUCT: Record<string, { text: string; tone: 'ok' | 'warn' | 'bad' | 'plain' }> = {
  on_track: { text: 'On track', tone: 'ok' },
  attention: { text: 'Needs attention', tone: 'warn' },
  blocked: { text: 'Blocked', tone: 'bad' },
}

export function FullBrief({ brief }: { brief: MorningBrief }) {
  return (
    <div className="space-y-6">
      <p className="text-lg text-mk-text">{brief.headline}</p>
      {brief.the_one_thing && (
        <div className="rounded-xl border border-mk-accent/30 bg-mk-accent/5 px-4 py-3">
          <p className={label}>The one thing today{brief.the_one_thing.product ? ` · ${brief.the_one_thing.product}` : ''}</p>
          <p className="mt-1 text-mk-text">{brief.the_one_thing.focus}</p>
          <p className="mt-1 text-sm text-mk-body">{brief.the_one_thing.why}</p>
        </div>
      )}
      {brief.top_decisions.length > 0 && (
        <div>
          <h3 className={label}>Decisions for you</h3>
          <ol className="mt-2 space-y-2">
            {brief.top_decisions.map((d, i) => (
              <li key={i} className={`${inset} px-4 py-3`}>
                <p className="text-mk-text">{d.question}</p>
                <p className="mt-1 text-sm text-mk-body">{seatName(d.exec) ?? 'The team'}{d.product ? ` · ${d.product}` : ''} recommends: <span className="text-mk-text">{d.recommendation}</span></p>
              </li>
            ))}
          </ol>
        </div>
      )}
      {(brief.moves ?? []).length > 0 && (
        <div>
          <h3 className={label}>Next moves</h3>
          <ul className="mt-2 space-y-2">
            {brief.moves.map((m, i) => {
              const t = MOVE[m.status] ?? { text: 'Needs your input', tone: 'plain' as const }
              return (
                <li key={i} className="flex flex-wrap items-start gap-2 text-sm">
                  <Tag tone={t.tone}>{t.text}</Tag>
                  <span className="min-w-0 flex-1 text-mk-body"><span className="font-medium text-mk-text">{seatName(m.exec) ?? 'The team'}{m.product ? ` · ${m.product}` : ''}:</span> {m.move}</span>
                </li>
              )
            })}
          </ul>
        </div>
      )}
      {brief.today_focus.length > 0 && (
        <div>
          <h3 className={label}>Your focus today</h3>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-mk-body">{brief.today_focus.map((f, i) => <li key={i}>{f}</li>)}</ul>
        </div>
      )}
      {brief.per_product.length > 0 && (
        <div>
          <h3 className={label}>Products</h3>
          <div className="mt-2 flex flex-wrap gap-2">
            {brief.per_product.map((p, i) => {
              const t = PRODUCT[p.status] ?? { text: p.status.replace('_', ' '), tone: 'plain' as const }
              return (
                <div key={i} className={`${inset} max-w-xs px-3 py-2`}>
                  <div className="flex flex-wrap items-center gap-2"><span className="text-sm text-mk-text">{p.product}</span><Tag tone={t.tone}>{t.text}</Tag></div>
                  <p className="mt-1 text-sm text-mk-body">{p.note}</p>
                </div>
              )
            })}
          </div>
        </div>
      )}
      {brief.overnight.length > 0 && (
        <div>
          <h3 className={label}>Overnight, in the brief’s words</h3>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-mk-body">
            {brief.overnight.map((o, i) => <li key={i}>{o.product ? <span className="font-medium text-mk-text">{o.product}: </span> : null}{o.summary}</li>)}
          </ul>
        </div>
      )}
      {brief.risks.length > 0 && (
        <div className="flex items-start gap-2 text-sm text-mk-warn"><AlertTriangle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" /><span><span className="sr-only">Risks: </span>{brief.risks.join(' · ')}</span></div>
      )}
    </div>
  )
}

/** This week against last, counted by code from real activity. */
export function Scoreboard({ a }: { a: Analytics }) {
  const moving = a.trends.filter(t => t.thisWeek || t.lastWeek)
  const arrow = (now: number, then: number) => now > then ? { s: '↑', w: 'up from', c: 'text-mk-ok' } : now < then ? { s: '↓', w: 'down from', c: 'text-mk-bad' } : { s: '→', w: 'same as', c: 'text-mk-muted' }
  return (
    <section aria-labelledby="scoreboard-heading" className="space-y-3">
      <div>
        <h2 id="scoreboard-heading" className="text-lg font-semibold text-mk-text">Scoreboard</h2>
        <p className="text-sm text-mk-body">This week against last, counted from real activity.</p>
      </div>
      <div className="flex flex-wrap gap-2">
        {moving.length === 0 && a.founderMetrics.length === 0 && <p className="text-sm text-mk-body">No activity in the last two weeks.</p>}
        {moving.map(t => {
          const d = arrow(t.thisWeek, t.lastWeek)
          return (
            <div key={t.name} className={`${inset} min-w-[140px] px-3 py-2`}>
              <p className="text-sm text-mk-body">{t.name}</p>
              <p className="text-lg text-mk-text">{t.thisWeek} <span className="text-sm text-mk-body"><span aria-hidden="true" className={d.c}>{d.s}</span><span className="sr-only">{d.w}</span> {t.lastWeek}</span></p>
            </div>
          )
        })}
        {a.founderMetrics.map(m => (
          <div key={m.metric} className={`${inset} min-w-[140px] px-3 py-2`}>
            <p className="text-sm text-mk-body">{m.metric}</p>
            <p className="text-lg text-mk-text">{m.latest}{m.previous !== null && <span className="text-sm text-mk-body"> was {m.previous}</span>}</p>
          </div>
        ))}
      </div>
      {a.stalls.length > 0 && (
        <div>
          <h3 className={label}>Not happening</h3>
          <ul className="mt-1.5 list-disc space-y-0.5 pl-5 text-sm text-mk-warn">{a.stalls.map((x, i) => <li key={i}>{x.what}: {x.days} days</li>)}</ul>
        </div>
      )}
    </section>
  )
}
