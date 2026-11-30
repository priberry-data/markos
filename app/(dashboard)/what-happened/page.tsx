import { AutoRefresh } from '@/components/execs/brief-client'
import { NightView, NoNights } from '@/components/what-happened/night'
import { lastFinishedNight, nightDetail, recentNights, runningNight } from '@/lib/ui/nights'

export const dynamic = 'force-dynamic'

// What happened: the latest night that ended (or the one running, before any has ended).
export default async function WhatHappenedPage() {
  const night = (await lastFinishedNight()) ?? (await runningNight())
  if (!night) return <NoNights />
  const [{ rows, calls, exact, runMs }, nights] = await Promise.all([nightDetail(night), recentNights(14)])
  return (
    <>
      <AutoRefresh active={night.status === 'running'} every={6000} />
      <NightView night={night} rows={rows} calls={calls} nights={nights} exact={exact} runMs={runMs} />
    </>
  )
}
