import Link from 'next/link'
import { db } from '@/lib/db'
import { AddGoal, ConfirmGoals, GoalRow, ProposeGoals } from '@/components/settings/goals'
import { cls } from '@/components/settings/styles'
import { listGoals } from '@/lib/engine/execs/goals'
import { settingsHref } from '@/lib/ui/settings'

export const dynamic = 'force-dynamic'

// What the company is working toward. Every seat reads these before it works.
export default async function GoalsPage() {
  const [goals, done, { data: products }] = await Promise.all([
    listGoals(['active', 'proposed']),
    listGoals(['achieved']),
    db().from('products').select('id, name').eq('status', 'active').order('created_at'),
  ])
  const name = new Map((products ?? []).map(p => [p.id as string, p.name as string]))
  const proposed = goals.some(g => g.status === 'proposed')
  return (
    <div className="mx-auto max-w-3xl space-y-6 px-4 py-8 md:px-8">
      <header className="space-y-1">
        <p><Link href={settingsHref('product')} className={cls.link}>Settings</Link></p>
        <h1 className="text-2xl font-bold text-mk-text sm:text-3xl">Goals</h1>
        <p className="text-mk-body">What the whole team is working toward. Every seat reads these before it does anything, and the morning brief tracks them.</p>
      </header>

      {goals.length === 0 ? (
        <section aria-labelledby="no-goals" className={cls.section}>
          <h2 id="no-goals" className={cls.h2}>No goals yet</h2>
          <p className={cls.lead}>Your Chief of Staff can draft them from your products’ own docs. You confirm or change them.</p>
          <ProposeGoals />
        </section>
      ) : (
        <section aria-labelledby="goals-heading" className={cls.section}>
          <h2 id="goals-heading" className={cls.h2}>Your goals</h2>
          {proposed && (
            <div className="flex flex-wrap items-center gap-3 rounded-xl border border-mk-line bg-mk-bg px-4 py-3">
              <p className="min-w-[240px] flex-1 text-mk-body">Your Chief of Staff drafted these from your docs. Change anything below, then confirm. Until you do, the team treats them as proposals.</p>
              <ConfirmGoals />
            </div>
          )}
          <ul className={cls.list}>{goals.map(g => <GoalRow key={g.id} g={g} productName={g.product_id ? name.get(g.product_id) ?? null : null} />)}</ul>
          <ProposeGoals again />
        </section>
      )}

      <section aria-labelledby="add-goal" className={cls.section}>
        <h2 id="add-goal" className={cls.h2}>Add a goal</h2>
        <AddGoal products={(products ?? []).map(p => ({ id: p.id as string, name: p.name as string }))} />
      </section>
      {done.length > 0 && <p className={cls.note}>{done.length === 1 ? 'One goal reached.' : `${done.length} goals reached.`}</p>}
    </div>
  )
}
