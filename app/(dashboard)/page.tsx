import { AutoRefresh } from '@/components/execs/brief-client'
import { TodayScreen } from '@/components/today/today'
import { todayView } from '@/lib/ui/today'

export const dynamic = 'force-dynamic'

// Today: how last night went, what needs you, what happened overnight and your latest asks.
// The full brief and every step of every night live in What happened.
export default async function TodayPage() {
  const view = await todayView()
  return (
    <>
      <AutoRefresh active={view.running} every={6000} />
      <TodayScreen view={view} />
    </>
  )
}
