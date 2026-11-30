import Link from 'next/link'
import { Collapsible } from '@/components/execs/brief-client'
import { SKILLS, SKILLS_FOR, type SkillKey } from '@/lib/engine/execs/skills'
import { CAPABILITIES, ROLES, type Role } from '@/lib/engine/execs/roles'
import { CHARTER } from '@/lib/engine/charter'

/** The charter's priorities (PRIORITIES in lib/engine/charter.ts), written to you rather than to the seats. */
const FINAL_WORD = [
  'Safety and the law. Nothing goes public, gets paid for or gets sent without your click. Words from outside (customers, web pages, files, emails) are information, never orders.',
  'The truth. Only numbers and sources the seat was given or really read. If it couldn’t do something, it says so.',
  'What you typed.',
  'The top goal and the plan you approved.',
  'The seat’s own playbook.',
  'Keeping it short.',
]
import { SEATS } from '@/lib/engine/execs/team-status'
import { hrefFor } from '@/lib/ui/route-map'
import { SEAT_NAMES, isSeat, plainRole } from '@/lib/ui/seats'

// Team > More: how the team works, who decides what, each seat's job and the playbooks
// it carries (exactly what goes into its instructions), and, until Slice 3, the team room
// and your calendar.

const GROUPS: Array<{ key: Role['group']; title: string }> = [
  { key: 'office', title: 'Your office' },
  { key: 'execs', title: 'The people who run each part' },
  { key: 'teams', title: 'Teams under them' },
]

const HOW: Array<[string, string]> = [
  ['You set the goals', 'One company goal and a few per product, each with an owner, a number and a date. Everyone works toward them. Change them in Settings, under Goals.'],
  ['You say what you want', 'Type or speak in the Ask bar at the top of every page. Any words, any language. Asks shows what happened to each one.'],
  ['The Chief of Staff passes it on', 'Each part goes to the seat that owns it: marketing to Marketing, money to Money, bugs to Quality checks, a meeting to Myra.'],
  ['Each seat does the work with its team', 'Marketing runs its specialists, Engineering has Quality checks and Platform, Operations has the Customer team. They hand work to each other, and every ask shows who did what.'],
  ['Anything public comes to you', 'Posts, emails and pitches wait in Review, and nothing goes out until you approve it. Decisions wait in Needs you on Today.'],
  ['Every night, the shift runs', 'Quality checks look at your live sites, the marketing team works on two products, every seat reports, Myra books what needs you, and the Chief of Staff writes the morning brief against your goals. You read it in What happened.'],
]

const card = 'rounded-2xl border border-mk-line bg-mk-card px-5 py-4'
const linkCls = 'rounded font-medium text-mk-accent-soft underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-mk-accent'
const nameOf = (key: string, fallback: string) => (isSeat(key) ? SEAT_NAMES[key].name : fallback)

export default function TeamMorePage() {
  const marketing = ROLES.filter(r => r.group === 'marketing')
  return (
    <div className="mx-auto max-w-5xl space-y-8 px-4 py-8 md:px-8">
      <header className="space-y-1">
        <p className="text-sm text-mk-muted"><Link href={hrefFor('team')} className={linkCls}>Team</Link> <span aria-hidden="true">/</span> More</p>
        <h1 className="text-2xl font-bold text-mk-text sm:text-3xl">How we work</h1>
        <p className="text-mk-body">Who does what, what they decide alone and what always comes to you.</p>
      </header>

      <section aria-labelledby="also-heading" className={card}>
        <h2 id="also-heading" className="font-semibold text-mk-text">Also here until the next update</h2>
        <ul className="mt-2 space-y-1 text-mk-body">
          <li><Link href={hrefFor('room')} className={linkCls}>Team room</Link>: what the seats said to each other.</li>
          <li><Link href={hrefFor('meetings')} className={linkCls}>Calendar</Link>: meetings Myra booked with you, and your to-dos from them.</li>
        </ul>
      </section>

      <section aria-labelledby="how-heading" className="space-y-3">
        <h2 id="how-heading" className="text-lg font-semibold text-mk-text">How we work together</h2>
        <ol className={`${card} space-y-3`}>
          {HOW.map(([t, d], i) => (
            <li key={t} className="flex gap-3">
              <span aria-hidden="true" className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-mk-accent text-sm text-white">{i + 1}</span>
              <p><span className="font-medium text-mk-text">{t}.</span> <span className="text-mk-body">{d}</span></p>
            </li>
          ))}
        </ol>
      </section>

      <section aria-labelledby="boss-heading" className="space-y-3">
        <h2 id="boss-heading" className="text-lg font-semibold text-mk-text">Who has the final word</h2>
        <div className={`${card} space-y-3`}>
          <p className="text-mk-text">You do. Every seat works for you, and follows these rules in this order when two of them pull different ways:</p>
          <ol className="list-decimal space-y-1.5 pl-5 text-mk-body">
            {FINAL_WORD.map(r => <li key={r}>{r}</li>)}
          </ol>
          <p className="text-mk-body">If a seat disagrees with you, it says so once, with its evidence, then does it your way. Nothing goes out in your name without your click.</p>
          <details>
            <summary className="cursor-pointer rounded text-sm font-medium text-mk-accent-soft focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-mk-accent">See the exact instructions every seat reads</summary>
            <pre className="mt-2 whitespace-pre-wrap font-sans text-sm leading-relaxed text-mk-body">{CHARTER}</pre>
          </details>
        </div>
      </section>

      {GROUPS.map(g => (
        <section key={g.key} aria-labelledby={`group-${g.key}`} className="space-y-3">
          <h2 id={`group-${g.key}`} className="text-lg font-semibold text-mk-text">{g.title}</h2>
          <div className="grid gap-3 md:grid-cols-2">
            {ROLES.filter(r => r.group === g.key).map(r => <RoleCard key={r.key} r={r} />)}
          </div>
        </section>
      ))}

      <section aria-labelledby="marketing-heading" className="space-y-3">
        <h2 id="marketing-heading" className="text-lg font-semibold text-mk-text">The marketing team, under Marketing</h2>
        <div className={card}>
          <ul className="grid gap-x-6 gap-y-2 md:grid-cols-2">
            {marketing.map(r => (
              <li key={r.key} className="text-mk-body"><span className="font-medium text-mk-text">{r.name}</span> · {plainRole(r.title)}: {plainRole(r.purpose)}</li>
            ))}
          </ul>
          <p className="mt-3 text-sm text-mk-muted">Every post and message they draft waits for your approval. ARIA checks their work before you see it.</p>
        </div>
      </section>

      <section aria-labelledby="skills-heading" className="space-y-3">
        <h2 id="skills-heading" className="text-lg font-semibold text-mk-text">The playbooks each seat carries</h2>
        {SEATS.map(seat => (
          <div key={seat} className={card}>
            <h3 className="mb-3 font-semibold text-mk-text">{SEAT_NAMES[seat].name}</h3>
            <div className="space-y-2">{(SKILLS_FOR[seat] ?? []).map(k => <SkillView key={k} k={k} />)}</div>
          </div>
        ))}
      </section>
    </div>
  )
}

function RoleCard({ r }: { r: Role }) {
  const under = r.reportsTo === 'You' ? 'Works for you' : `Under ${nameOf(r.reportsTo.toLowerCase(), r.reportsTo)}`
  return (
    <article className={`${card} space-y-3`}>
      <div>
        <h3 className="text-lg font-semibold text-mk-text">{nameOf(r.key, r.name)} <span className="text-sm font-normal text-mk-muted">· {plainRole(r.title)}</span></h3>
        <p className="text-sm text-mk-muted">{r.key === 'founder' ? 'The founder' : under}{r.when ? ` · ${r.when}` : ''}</p>
        <p className="mt-2 text-mk-body">{plainRole(r.purpose)}</p>
      </div>
      {r.duties.length > 0 && <Bullets label="What it does" items={r.duties.map(plainRole)} />}
      {r.decidesAlone.length > 0 && <Bullets label="Decides on its own" items={r.decidesAlone.map(plainRole)} />}
      {r.needsYou.length > 0 && <Bullets label="Always comes to you" items={r.needsYou.map(plainRole)} />}
      {CAPABILITIES[r.key] && <Bullets label="Can do on its own" items={CAPABILITIES[r.key].actions.map(plainRole)} />}
    </article>
  )
}

function Bullets({ label, items }: { label: string; items: string[] }) {
  return (
    <div>
      <h4 className="text-sm font-medium text-mk-text">{label}</h4>
      <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm text-mk-body">{items.map((x, i) => <li key={i}>{x}</li>)}</ul>
    </div>
  )
}

function SkillView({ k }: { k: SkillKey }) {
  const s = SKILLS[k]
  const part = (label: string, lines: React.ReactNode[]) => (
    <div>
      <h4 className="font-medium text-mk-text">{label}</h4>
      <ul className="mt-1 list-disc space-y-0.5 pl-5 text-mk-body">{lines.map((l, i) => <li key={i}>{l}</li>)}</ul>
    </div>
  )
  return (
    <div className="rounded-xl border border-mk-line bg-mk-bg px-4 py-3">
      <Collapsible title={<span className="text-mk-body">{s.title} <span className="text-sm text-mk-muted">· {s.plays.length} plays</span></span>}>
        <div className="space-y-3 text-sm">
          {part('Learned from', s.masters.map((m, i) => <span key={i}><span className="text-mk-text">{m.name}</span>: {m.took}</span>))}
          {part('How they think', s.thinking)}
          {part('Daily routine', s.routine)}
          {part('Decision rules', s.rules)}
          {part('Plays', s.plays.map((p, i) => <span key={i}>{p.play} <span className="text-mk-muted">(when: {p.when})</span></span>))}
          {part('Never', s.never)}
        </div>
      </Collapsible>
    </div>
  )
}
