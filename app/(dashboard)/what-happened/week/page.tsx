import Link from 'next/link'
import { readWeek } from '@/lib/company/week'
import { WeekSummary } from '@/components/week/week'
import { hrefFor } from '@/lib/ui/route-map'

export const dynamic = 'force-dynamic'

// This week (Slice 5b-5): the Monday page, any day. Built by code from the last 7 days; no AI call.
export default async function WeekPage() {
  const week = await readWeek()
  return (
    <div className="mx-auto max-w-3xl space-y-6 px-4 py-8 md:px-8">
      <header className="space-y-2">
        <h1 className="text-2xl font-bold text-mk-text sm:text-3xl">This week</h1>
        <p className="text-sm"><Link href={hrefFor('whatHappened')} className="rounded font-medium text-mk-accent-soft underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-mk-accent">What happened each night</Link></p>
      </header>
      {week.ready
        ? <WeekSummary week={week} />
        : <p className="rounded-2xl border border-mk-line bg-mk-card px-5 py-4 text-mk-body">Your first week isn’t over yet. This page fills in 7 days after the team’s first night.</p>}
    </div>
  )
}
