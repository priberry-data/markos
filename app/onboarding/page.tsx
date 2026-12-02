import Link from 'next/link'
import { redirect } from 'next/navigation'
import { Zap } from 'lucide-react'
import { YourAi } from '@/components/engine/your-ai'
import { FullTest } from '@/components/settings/full-test'
import { WhatBuilding } from '@/components/onboarding/what-building'
import { FirstGoal } from '@/components/onboarding/first-goal'
import { cls } from '@/components/settings/styles'
import { aiStatus } from '@/lib/llm/ai-status'
import { applyModelSettings } from '@/lib/engine/execs/context'
import { hrefFor, productEditHref } from '@/lib/ui/route-map'
import { modelTests } from '@/lib/ui/settings-view'
import { defaultGoal, setupRows } from '@/lib/company/onboarding'
import { onboardingStep } from '@/lib/company/onboarding-text'
import { readNightSchedule } from '@/lib/company/night-health'
import { now } from '@/lib/utils/clock'

export const dynamic = 'force-dynamic'

const STEPS = ['Your AI', 'What are you building?', 'Your first goal'] as const

/** Tonight's line with this product's nights on, or null if it can't be worked out. No AI call. */
async function tonightFor(productId: string): Promise<string | null> {
  try {
    const [{ portfolio }, { tonightPlan }, { NIGHT_ATTEMPTS, PORTFOLIO_REPORTS }, { tonightLine }] = await Promise.all([
      import('@/lib/engine/execs/context'), import('@/lib/company/tonight'), import('@/lib/engine/execs/night'), import('@/lib/company/planner'),
    ])
    const products = (await portfolio()).filter(p => p.night_enabled || p.id === productId)
    return tonightLine(await tonightPlan(products, { start: now(), attemptCap: NIGHT_ATTEMPTS, portfolioReports: PORTFOLIO_REPORTS.length }))
  } catch {
    return null
  }
}

/**
 * First run, in three screens (Slice 5b-3): your AI and its full-size Test, what you are building,
 * and your first goal. Done once every product has an active goal or a launch; until then screen
 * 3 stays open for the product that isn't.
 */
export default async function OnboardingPage({ searchParams }: { searchParams: Promise<{ step?: string; product?: string }> }) {
  const { step, product } = await searchParams
  const where = onboardingStep(await setupRows(), step, product)
  if (where.redirect) redirect(hrefFor('today'))
  await applyModelSettings()
  const { n, target } = where

  return (
    <div className="min-h-screen bg-mk-bg px-6 py-12">
      <div className="mx-auto max-w-2xl space-y-6">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-mk-accent"><Zap className="h-4 w-4 text-white" /></div>
          <h1 className="text-2xl font-bold text-mk-text">Welcome to MarkOS</h1>
        </div>
        <ol className="flex flex-wrap gap-x-4 gap-y-1 text-sm" aria-label="Setup">
          {STEPS.map((s, i) => (
            <li key={s} aria-current={i + 1 === n ? 'step' : undefined} className={i + 1 === n ? 'font-medium text-mk-text' : 'text-mk-muted'}>{i + 1} · {s}</li>
          ))}
        </ol>

        {n === 1 && (
          <section className={cls.section} aria-labelledby="s1">
            <h2 id="s1" className={cls.h2}>Your AI</h2>
            <p className={cls.note}>Which AI runs your team: your Claude plan, any API key, or a free model on this computer. You can change it any time in Settings.</p>
            <YourAi status={aiStatus()} />
            <FullTest models={modelTests()} />
            <p className={cls.note}>You can skip the test; your AI then reads “Not tested yet” until you run it in Settings.</p>
            <Link href="/onboarding?step=2" className={cls.primary}>Next: what are you building?</Link>
          </section>
        )}

        {n === 2 && (
          <section className={cls.section} aria-labelledby="s2">
            <h2 id="s2" className={cls.h2}>What are you building?</h2>
            {target ? (
              <>
                <p className="text-mk-body">{target.name} is saved. It does nothing until you pick its first goal.</p>
                <div className="flex flex-wrap gap-3">
                  <Link href={`/onboarding?step=3&product=${target.id}`} className={cls.primary}>Next: your first goal</Link>
                  <Link href={productEditHref(target.id)} className={cls.secondary}>Change its details</Link>
                </div>
              </>
            ) : <WhatBuilding />}
            <Link href="/onboarding?step=1" className={cls.link}>Back</Link>
          </section>
        )}

        {n === 3 && target && (
          <section className={cls.section} aria-labelledby="s3">
            <h2 id="s3" className={cls.h2}>Your first goal for {target.name}</h2>
            <FirstGoal productId={target.id} goal={defaultGoal(target.name)} tonight={await tonightFor(target.id)} scheduled={readNightSchedule() !== null} />
            <Link href={`/onboarding?step=2&product=${target.id}`} className={cls.link}>Back</Link>
          </section>
        )}
      </div>
    </div>
  )
}
