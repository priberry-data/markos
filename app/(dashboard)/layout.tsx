import { db } from '@/lib/db'
import { redirect } from 'next/navigation'
import { Nav } from '@/components/shell/nav'
import { AskBar } from '@/components/shell/ask-bar'
import { Keys } from '@/components/shell/keys'
import { Palette } from '@/components/shell/palette'
import { weekIsReady } from '@/lib/company/week'
import { listSeats } from '@/lib/company/seats'
import { Attention } from '@/components/shell/attention'
import { Presence, SafetyBanners } from '@/components/company/safety'
import { holdState, toView } from '@/lib/company/controls'
import { nightHealth, nightNeedsBanner, readNightSchedule, type NightRow } from '@/lib/company/night-health'
import { needsYou, needsYouCount } from '@/lib/ui/needs-you'
import { aiStatus } from '@/lib/llm/ai-status'
import { applyModelSettings } from '@/lib/engine/execs/context'
import { askPrice, priceText } from '@/lib/company/price'
import { localZone, now } from '@/lib/utils/clock'
import { supportAlarms } from '@/lib/company/support/alarms'

// Every page shows live data (products, drafts, the night shift): never pre-render.
export const dynamic = 'force-dynamic'

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const supabase = db()
  const [{ data: products }, items, hold, { data: lastNight }, seats, week, , alarms] = await Promise.all([
    supabase.from('products').select('id, name').eq('status', 'active').order('created_at'),
    needsYou(),
    holdState().then(toView),
    supabase.from('nights').select('id, status, started_at, finished_at, error_message, paused_reason, log')
      .order('started_at', { ascending: false }).limit(1).maybeSingle(),
    listSeats().catch(() => []),
    // This week (5b-5) is in the palette once the first finished night is 7 days old.
    weekIsReady().catch(() => ({ ready: false, today: false })),
    applyModelSettings(),
    // Support's alarms (6b-2): code's words only.
    supportAlarms().catch(() => []),
  ])

  // No login and no separate onboarding gate: with no products yet, the only
  // useful screen is the first-product wizard.
  if (!products || products.length === 0) redirect('/onboarding')

  // Last night's shift, judged now (nothing is written at boot).
  const schedule = readNightSchedule()
  const night = nightHealth({ lastNight: lastNight as NightRow | null, schedule, now: now(), tz: localZone() })
  const ai = aiStatus()
  // The Ask bar's "about how many AI calls" line: once per request, never while typing.
  const price = await askPrice().then(priceText).catch(() => null)

  return (
    <div className="min-h-screen bg-mk-bg">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-lg focus:bg-mk-card focus:px-4 focus:py-2 focus:text-mk-text focus:outline-2 focus:outline-mk-accent">
        Skip to the page
      </a>
      <Nav productCount={products.length} needsYou={needsYouCount(items)} hold={hold}
        aiLabel={ai.teamReady ? ai.teamLabel : 'Not set up yet'}
        nextShift={schedule ? `Next shift ${String(schedule.hour).padStart(2, '0')}:00` : 'The night shift isn’t scheduled'} />
      <div className="min-w-0 md:ml-56">
        <div className="sticky top-0 z-30 border-b border-mk-line bg-mk-bg/95 px-4 py-3 backdrop-blur-sm md:px-8">
          <AskBar price={price} />
        </div>
        <Presence initial={hold} />
        <Attention />
        <SafetyBanners initial={hold} night={nightNeedsBanner(night) ? night : null} support={alarms} />
        <main id="main" tabIndex={-1} className="focus:outline-none">
          {children}
        </main>
      </div>
      <Keys />
      <Palette state={{
        paused: hold.kind === 'paused',
        seats: seats.filter(s => s.status !== 'retired').map(s => ({ key: s.key })),
        products: products.map(p => ({ id: p.id as string, name: p.name as string })),
        week: week.ready,
      }} />
    </div>
  )
}
