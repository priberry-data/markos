import Link from 'next/link'
import { YourAi } from '@/components/engine/your-ai'
import { CompanyControls } from '@/components/company/safety'
import { NightControls } from '@/components/execs/brief-client'
import { hrefFor } from '@/lib/ui/route-map'
import { SCHEDULE_COMMAND, SETTINGS_SECTIONS, type SettingsSection } from '@/lib/ui/settings'
import type { SettingsView } from '@/lib/ui/settings-view'
import { minutesPerDayLine } from '@/lib/ui/attention'
import type { ControlsView } from '@/lib/company/controls'
import { Appearance } from './appearance'
import { Connections } from './connections'
import { OutsideConnections } from './outside-connections'
import { AiEngineerSettings } from './ai-engineer'
import { CalendarSettings } from './calendar'
import { HouseRules } from './house-rules'
import { KeepLocal } from './keep-local'
import { FullTest } from './full-test'
import { Fallback } from './fallback'
import { Repeats } from './repeats'
import { SimpleAnswers } from './simple-answers'
import { MorningEmail } from './morning-email'
import { Privacy } from './privacy'
import { SeatModels } from './seat-models'
import { SpendCaps } from './spend-caps'
import { State } from './state'
import { You } from './you'
import { cls } from './styles'

// Settings in one place (design §9): every section on one page, in the design's order, with
// a list of links at the top. Advanced is folded away. Synchronous from a view, so a test
// can render it without a database.

const LABEL = Object.fromEntries(SETTINGS_SECTIONS.map(s => [s.id, s.label])) as Record<SettingsSection, string>

function Section({ id, lead, children }: { id: SettingsSection; lead?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-heading`} className={cls.section}>
      <div className="space-y-1">
        <h2 id={`${id}-heading`} className={cls.h2}>{LABEL[id]}</h2>
        {lead && <p className={cls.lead}>{lead}</p>}
      </div>
      {children}
    </section>
  )
}

function holdWords(h: ControlsView, tz: string): string {
  const day = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: tz })
  if (h.kind === 'paused') return 'Paused now. Nothing runs and nothing is sent until you press Resume.'
  if (h.kind === 'away' && h.until) return `Away until ${day(h.until)}. Sends wait for you.`
  if (h.kind === 'away_auto') return 'Away, because you haven’t visited for 3 days. Sends wait for you.'
  return 'Neither is on.'
}

export function SettingsScreen({ view, tz }: { view: SettingsView; tz: string }) {
  const { night, products: prods, advanced: adv } = view
  return (
    <div className="mx-auto max-w-3xl space-y-6 px-4 py-8 md:px-8">
      <header className="space-y-1">
        <h1 className="text-2xl font-bold text-mk-text sm:text-3xl">Settings</h1>
        <p className="text-mk-body">Your AI, the night shift, connections and limits. Everything you can change is on this page.</p>
      </header>

      <nav aria-label="Sections of Settings">
        <ul className="flex flex-wrap gap-x-4 gap-y-2">
          {SETTINGS_SECTIONS.filter(s => (s.id !== 'repeats' || view.repeats?.length) && (s.id !== 'ai-engineer' || view.engineer) && (s.id !== 'calendar' || view.calendar)).map(s => (
            <li key={s.id}><a href={`#${s.id}`} className={cls.link}>{s.label}</a></li>
          ))}
        </ul>
      </nav>

      <Section id="your-ai" lead="Which AI runs your team: your Claude plan, any API key, or a free model on this computer. Test checks that it answers.">
        <YourAi status={view.ai} />
        {view.places && (view.places.team || view.places.search) && (
          <ul className="space-y-1">
            {view.places.team && <li className={cls.note}>Your team’s AI runs {view.places.team}.</li>}
            {view.places.search && <li className={cls.note}>Web: {view.places.search}.</li>}
          </ul>
        )}
        {view.tests && <FullTest models={view.tests} />}
        {view.privacy.keepLocal && <KeepLocal k={view.privacy.keepLocal} />}
        {view.fallback && <Fallback f={view.fallback} />}
      </Section>

      <Section id="night-shift">
        <div className={cls.row}>
          <span className="min-w-0 flex-1 text-mk-body">{night.words.line}</span>
          <State on={night.words.on}>{night.words.on ? 'On' : 'Off'}</State>
        </div>
        {night.words.note && <p className={cls.note}>{night.words.note}</p>}
        {!night.words.on && (
          <p className="text-mk-body">To schedule it, run <code className={cls.code}>{SCHEDULE_COMMAND}</code> in the MarkOS folder.</p>
        )}
        <p className="text-mk-body">
          {night.running ? 'Tonight’s shift is working now. ' : 'Start tonight’s work now, without waiting: '}
          <NightControls running={night.running} />
        </p>
        <p className={cls.note}>
          A night stops at {night.attempts} AI calls, or after {night.hours} hours on a model on this computer, and at your night cap under Spend and caps.
        </p>
        {night.unpriced.length > 0 && (
          <p className={cls.note}>
            No dollar cap for {night.unpriced.join(', ')}: MarkOS doesn’t know this AI’s price, so it shows its calls as “price unknown”, not $0. The {night.attempts}-call and {night.hours}-hour limits still apply.
          </p>
        )}
      </Section>

      {view.repeats && view.repeats.length > 0 && (
        <Section id="repeats" lead="Asks you chose to repeat. They run in the night shift, inside the same limits, and never act on your behalf.">
          <Repeats repeats={view.repeats} tz={tz} />
        </Section>
      )}

      <Section id="connections" lead="Where MarkOS may post, send and read. Nothing is posted or sent to anyone else without your click.">
        <Connections c={view.connections} />
        {view.connections.outside && <OutsideConnections rows={view.connections.outside} productId={view.products.active?.id ?? null} productName={view.products.active?.name ?? null} />}
        <MorningEmail m={view.morningEmail} />
      </Section>

      {view.calendar && (
        <Section id="calendar">
          <CalendarSettings c={view.calendar} tz={tz} />
        </Section>
      )}

      {view.engineer && (
        <Section id="ai-engineer" lead="How the AI Engineer’s pull requests read, and its copies of your repos on this computer.">
          <AiEngineerSettings e={view.engineer} />
        </Section>
      )}

      <Section id="spend" lead="Caps on what AI work may cost. Billed AI counts only AI keys that bill per call.">
        <SpendCaps runBudgetUsd={view.spend.runBudgetUsd} nightBudgetUsd={view.spend.nightBudgetUsd} billedUsd={view.spend.billedUsd} />
        <p className={cls.note}>
          On Claude Code nothing is billed per call: the caps count what the same work would cost on the API, so they limit how much of your plan is used. Models on this computer cost nothing.
          MarkOS knows the price of Gemini, the Anthropic API and OpenRouter. For other API keys it can’t see prices, so set a spending limit with that provider too.
        </p>
      </Section>

      <Section id="away">
        <ul className={cls.list}>
          <li className="py-3 text-mk-body"><span className="font-medium text-mk-text">Pause</span> stops every AI call and holds every send until you press Resume.</li>
          <li className="py-3 text-mk-body"><span className="font-medium text-mk-text">Away until a date</span> holds every post and every email to anyone else, and keeps the nights small. The morning brief to your own address still comes, if you turned it on. It starts by itself after 3 days without a visit.</li>
        </ul>
        <p className="text-mk-text">{holdWords(view.hold, tz)}</p>
        <CompanyControls initial={view.hold} />
        {minutesPerDayLine(view.attention?.perDay) && (
          <p className={cls.note}>{minutesPerDayLine(view.attention?.perDay)}, counted only while MarkOS is open and in use. It stays on this computer.</p>
        )}
      </Section>

      <Section id="backups">
        <p className="text-mk-body">
          {night.words.on
            ? 'After each scheduled night shift, MarkOS backs up your data to this folder'
            : 'Backups are made after each scheduled night shift, and the night shift isn’t scheduled yet, so nothing is backed up by itself. They go to this folder'}
          {view.backups.where === 'icloud' && ' in iCloud Drive, so they survive this computer:'}
          {view.backups.where === 'custom' && ', the one you set in MARKOS_BACKUP_DIR:'}
          {view.backups.where === 'here' && ' on this computer:'}
        </p>
        <p><code className={`${cls.code} break-all`}>{view.backups.folder}</code></p>
        <p className={cls.note}>
          It keeps the newest 30. To back up now, run <code className={cls.code}>node scripts/markos.mjs backup</code> in the MarkOS folder.
          {view.backups.where === 'icloud' && ' To keep backups on this Mac instead, set MARKOS_BACKUP_DIR to a local folder.'}
        </p>
      </Section>

      <Section id="privacy" lead="What leaves this computer.">
        <Privacy reader={view.privacy.reader} mac={view.privacy.mac} keepLocal={view.privacy.keepLocal} />
      </Section>

      <Section id="product">
        {prods.count <= 1 && prods.active ? (
          <>
            <p className="text-mk-body">
              <span className="font-medium text-mk-text">{prods.active.name}</span>
              {prods.active.url && <span className="text-mk-muted"> · {prods.active.url}</span>}
            </p>
            <ul className="flex flex-wrap gap-x-4 gap-y-2">
              <li><Link href={hrefFor('settingsProduct')} className={cls.link}>Product details</Link></li>
              <li><Link href={hrefFor('goals')} className={cls.link}>Goals</Link></li>
              <li><Link href={hrefFor('newProduct')} className={cls.link}>Add a second product</Link></li>
            </ul>
          </>
        ) : (
          <>
            <p className="text-mk-body">You have {prods.count} products. Each one’s details and goals are on Products.</p>
            <ul className="flex flex-wrap gap-x-4 gap-y-2">
              <li><Link href={hrefFor('products')} className={cls.link}>Products</Link></li>
              <li><Link href={hrefFor('goals')} className={cls.link}>Goals</Link></li>
              <li><Link href={hrefFor('newProduct')} className={cls.link}>Add a product</Link></li>
            </ul>
          </>
        )}
      </Section>

      <section id="advanced" aria-labelledby="advanced-heading" className={cls.section}>
        {/* The heading sits outside <summary>, where some screen readers drop its heading role. */}
        <h2 id="advanced-heading" className={cls.h2}>{LABEL.advanced}</h2>
        <p className="text-mk-body">Which AI each seat uses, house rules, you, and how MarkOS looks.</p>
        <details className="group">
          <summary className="inline-block cursor-pointer list-none rounded-lg text-sm font-medium text-mk-accent-soft focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-mk-accent">
            <span className="group-open:hidden">Show advanced settings</span>
            <span className="hidden group-open:inline">Hide advanced settings</span>
          </summary>
          <div className="mt-6 space-y-8">
            <div className="space-y-2">
              <h3 className="font-medium text-mk-text">A model per seat</h3>
              <p className={cls.note}>Each seat follows your team’s AI unless you pick one here, and a seat or role you pick one for keeps your choice. A role you added otherwise follows the seat it works under, and the AI Engineer runs on Claude Code. Web searches run on an AI that can search (see Your AI).</p>
              <SeatModels seats={adv.seats} hired={adv.hired} models={adv.models} />
            </div>
            {view.tests && view.tests.length > 0 && (
              <div className="space-y-2">
                <h3 className="font-medium text-mk-text">Simple answers</h3>
                <p className={cls.note}>A model asked for simple answers does one piece of work per call and can’t hand work on; the brief it writes has no decisions. MarkOS turns this on by itself for a model that fails the full-size test or needs a second try.</p>
                <SimpleAnswers models={view.tests} />
              </div>
            )}
            {adv.rulesFor && (
              <div className="space-y-2">
                <h3 className="font-medium text-mk-text">House rules for {adv.rulesFor.name}</h3>
                <p className={cls.note}>Every seat follows these. A rule is added when you say No with a reason, or you can write your own.</p>
                <HouseRules product={adv.rulesFor} rules={adv.rules} />
              </div>
            )}
            <div className="space-y-2">
              <h3 className="font-medium text-mk-text">You</h3>
              <You {...adv.you} />
            </div>
            <div className="space-y-2">
              <h3 className="font-medium text-mk-text">Appearance</h3>
              <Appearance />
            </div>
          </div>
        </details>
      </section>
    </div>
  )
}
