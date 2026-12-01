import { AutoRefresh } from '@/components/execs/brief-client'
import { NightView, NoNights } from '@/components/what-happened/night'
import { lastFinishedNight, nightDetail, recentNights, runningNight } from '@/lib/ui/nights'
import { attentionLine, minutesPerDay } from '@/lib/company/attention'

export const dynamic = 'force-dynamic'

// What happened: the latest night that ended (or the one running, before any has ended).
export default async function WhatHappenedPage() {
  const night = (await lastFinishedNight()) ?? (await runningNight())
  if (!night) return <NoNights />
  const [{ rows, calls, exact, runMs }, nights, perDay] = await Promise.all([nightDetail(night), recentNights(14), minutesPerDay().catch(() => null)])
  return (
    <>
      <AutoRefresh active={night.status === 'running'} every={6000} />
      <NightView night={night} rows={rows} calls={calls} nights={nights} exact={exact} runMs={runMs} attention={attentionLine(perDay)} />
    </>
  )
}
