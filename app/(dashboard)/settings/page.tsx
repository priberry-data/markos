import { db } from '@/lib/db'
import { getActiveProduct } from '@/lib/products/active'
import { AGENTS, AGENT_KEYS, MODEL_CHOICES, OPEN_PROVIDERS, modelFor, refToString, setModelOverrides, type AgentKey } from '@/lib/llm/models'
import { aiStatus, modelLabel } from '@/lib/llm/ai-status'
import { Settings } from 'lucide-react'
import { Card, PageHeader, SectionTitle } from '@/components/engine/ui'
import { WorkingDay } from '@/components/execs/office-client'
import { DataConnections } from '@/components/execs/data-connections'
import { dataConnections } from '@/lib/engine/execs/data-team'
import { pageReader } from '@/lib/api/firecrawl'
import { modelPriceUnknown } from '@/lib/company/spend'
import { NIGHT_ATTEMPTS, NIGHT_HOURS } from '@/lib/engine/execs/night'
import { SettingsClient } from './settings-client'

export const dynamic = 'force-dynamic'

export default async function SettingsPage() {
  const supabase = db()
  const { product } = await getActiveProduct(supabase)
  const [{ data: profile }, { data: tokens }, { data: rules }] = await Promise.all([
    supabase.from('profiles').select('*').eq('id', 1).single(),
    // Only platform + username reach the browser — never the tokens themselves.
    supabase.from('social_tokens').select('platform, username'),
    product ? supabase.from('house_rules').select('id, rule, origin').eq('product_id', product.id).eq('active', true).order('created_at') : Promise.resolve({ data: [] }),
  ])
  setModelOverrides((profile?.agent_models ?? {}) as Partial<Record<AgentKey, string>>)

  const team = modelFor('chief_of_staff')
  // Every model in use shows in the per-agent lists, plus the team's own AI.
  const extra = [team, ...AGENT_KEYS.map(k => modelFor(k))].filter(r => OPEN_PROVIDERS.includes(r.provider))
  // AIs MarkOS can't price get no dollar cap: say so beside the night cap (gap J).
  const unpriced = [...new Set([team, ...AGENT_KEYS.map(k => modelFor(k))].filter(modelPriceUnknown).map(r => modelLabel(r)))]
  const models = [
    ...MODEL_CHOICES.map(m => ({ value: refToString(m.ref), label: m.label, note: m.note })),
    ...[...new Set(extra.map(refToString))].map(v => ({ value: v, label: modelLabel(extra.find(r => refToString(r) === v)!), note: '' })),
  ]

  return (
    <div className="p-8 max-w-3xl">
      <PageHeader icon={Settings} title="Settings" />
      <div className="mb-6"><DataConnections conns={await dataConnections()} /></div>
      <Card className="mb-6">
        <SectionTitle>Your working day <span className="text-xs font-normal text-mk-muted">· Myra books meetings only inside your meeting windows; the rest is focus time</span></SectionTitle>
        <WorkingDay p={{
          work_start: profile?.work_start ?? '10:00', work_end: profile?.work_end ?? '19:00',
          meeting_windows: profile?.meeting_windows ?? '11:00-13:00,16:00-18:00',
          max_meetings_per_day: Number(profile?.max_meetings_per_day ?? 3), night_budget_usd: Number(profile?.night_budget_usd ?? 20),
        }} />
        {unpriced.length > 0 && (
          <p className="text-xs text-mk-warn mt-3">
            No dollar cap for {unpriced.join(', ')}: this AI&apos;s price is unknown, so MarkOS can&apos;t count what it costs and shows its calls as &ldquo;price unknown&rdquo;, not $0.
            The night shift still stops at {NIGHT_ATTEMPTS} AI calls and {NIGHT_HOURS} hours.
          </p>
        )}
      </Card>
      <SettingsClient
        profile={{ name: profile?.name ?? '', role: profile?.role ?? '', company: profile?.company ?? '', sender_email: profile?.sender_email ?? '', run_budget_usd: Number(profile?.run_budget_usd ?? 1) }}
        providers={{ resend: Boolean(process.env.RESEND_API_KEY), resendFrom: Boolean(process.env.RESEND_FROM_EMAIL) }}
        ai={aiStatus()}
        agents={AGENT_KEYS.filter(k => k !== 'assistant').map(k => ({ key: k, name: AGENTS[k].name, title: AGENTS[k].title, current: refToString(modelFor(k)) }))}
        models={models}
        product={product ? { id: product.id, name: product.name } : null}
        rules={(rules ?? []) as Array<{ id: string; rule: string; origin: string }>}
        connected={(tokens ?? []) as Array<{ platform: string; username: string | null }>}
      />
      <PrivacyCard reader={pageReader()} mac={process.platform === 'darwin'} />
    </div>
  )
}

/** What leaves this computer, and the switches for it. The README's Privacy section has the full list. */
function PrivacyCard({ reader, mac }: { reader: { firecrawl: boolean; jina: boolean }; mac: boolean }) {
  return (
    <Card className="mt-6">
      <SectionTitle>Privacy <span className="text-xs font-normal text-mk-muted">· what leaves this computer</span></SectionTitle>
      <ul className="text-xs text-mk-muted space-y-2 list-disc pl-4">
        <li><span className="text-mk-text">Your AI.</span> Prompts go to the AI you pick above, and web searches to the AI that searches. A model on this computer keeps prompts here, but if Claude Code or an API key is also set up, searches go there.</li>
        <li>
          <span className="text-mk-text">Reading your product&apos;s site.</span>{' '}
          {reader.firecrawl ? 'Firecrawl reads it (FIRECRAWL_API_KEY is set), so the address goes to Firecrawl. ' : reader.jina ? '' : 'This computer reads the page itself, as QA\'s nightly page checks do. '}
          {reader.jina
            ? 'The r.jina.ai page reader is ON (MARKOS_JINA_READER=1): when Firecrawl isn\'t set up or fails, the address goes to r.jina.ai. Remove that line from .env.local and restart MarkOS to turn it off.'
            : 'The r.jina.ai page reader is off. To use it when Firecrawl isn\'t set up or fails, add MARKOS_JINA_READER=1 to .env.local and restart MarkOS.'}
        </li>
        {mac && <li><span className="text-mk-text">Backups.</span> The nightly backup goes to iCloud Drive → MarkOS Backups when iCloud Drive is on. To keep backups on this Mac, set MARKOS_BACKUP_DIR to a local folder in ~/.zshenv.</li>}
        <li><span className="text-mk-text">Dictation.</span> The mic uses your browser&apos;s speech recognition; Chrome may send the audio to Google to turn it into text. Typing sends nothing.</li>
        <li><span className="text-mk-text">Only after you say so:</span> emails go out through Resend when you click Send; posts go to X or LinkedIn at their time once you&apos;ve approved them.</li>
        <li><span className="text-mk-text">No telemetry.</span> MarkOS sends no usage data, and turns off Next.js&apos;s own telemetry when it builds and starts.</li>
      </ul>
    </Card>
  )
}
