import { notFound } from 'next/navigation'
import { AutoRefresh } from '@/components/execs/brief-client'
import { NightView } from '@/components/what-happened/night'
import { nightDetail, readNight, recentNights } from '@/lib/ui/nights'

export const dynamic = 'force-dynamic'

// One night in What happened: every step, the full brief under #brief, and the nights before.
export default async function NightPage({ params }: { params: Promise<{ nightId: string }> }) {
  const { nightId } = await params
  const night = await readNight(nightId)
  if (!night) notFound()
  const [{ rows, calls, exact, runMs }, nights] = await Promise.all([nightDetail(night), recentNights(14)])
  return (
    <>
      <AutoRefresh active={night.status === 'running'} every={6000} />
      <NightView night={night} rows={rows} calls={calls} nights={nights} exact={exact} runMs={runMs} />
    </>
  )
}
