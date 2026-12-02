import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { db } from '@/lib/db'
import { SEAT_NAMES, isSeat, retiredSeatPage } from '@/lib/ui/seats'
import { isHireKey } from '@/lib/engine/schemas'
import { listSeats } from '@/lib/company/seats'
import { hrefFor } from '@/lib/ui/route-map'
import { seatTabs } from '@/lib/ui/seat-views'
import { SeatTabs, ProductSwitch } from '@/components/shell/seat-tabs'

// One seat on Team: its desk and the views it owns, as tabs. With two or more products,
// a switch picks which product those views show.
export default async function SeatLayout({ children, params }: { children: React.ReactNode; params: Promise<{ seat: string }> }) {
  const { seat } = await params
  // A retired seat's page goes to the seat that took over (3b-4: Myra's calendar seat → the Chief of Staff).
  const moved = retiredSeatPage(seat)
  if (moved) redirect(moved)
  if (!isSeat(seat)) notFound()
  // A hired seat (6a-2) has a room only while it is on the team (a row that isn't retired).
  if (isHireKey(seat) && !(await listSeats()).some(r => r.key === seat && r.status !== 'retired')) notFound()
  const supabase = db()
  const [{ data: profile }, { data: products }] = await Promise.all([
    supabase.from('profiles').select('active_product_id').eq('id', 1).single(),
    supabase.from('products').select('id, name, announcing_launch, raising, ad_budget_monthly').eq('status', 'active').order('created_at'),
  ])
  const list = products ?? []
  const active = list.find(p => p.id === profile?.active_product_id) ?? list[0]
  const tabs = seatTabs(seat, {
    press: Boolean(active?.announcing_launch),
    ads: Number(active?.ad_budget_monthly ?? 0) > 0,
    fundraising: Boolean(active?.raising),
  })

  const crumb = (
    <>
      <Link href={hrefFor('team')} className="rounded text-mk-accent-soft underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-mk-accent">Team</Link>
      {' '}<span aria-hidden="true">/</span> <span className="font-medium text-mk-text">{SEAT_NAMES[seat].name}</span>
    </>
  )

  return (
    <div>
      {(tabs.length > 1 || list.length > 1) ? (
        <div className="border-b border-mk-line px-4 md:px-8 pt-4">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-2">
            <p className="text-sm text-mk-muted">{crumb}</p>
            {list.length > 1 && active && (
              <ProductSwitch products={list.map(p => ({ id: p.id as string, name: p.name as string }))} currentId={active.id as string} />
            )}
          </div>
          {tabs.length > 1 && <SeatTabs tabs={tabs} />}
        </div>
      ) : (
        <p className="px-4 pt-4 text-sm text-mk-muted md:px-8">{crumb}</p>
      )}
      {children}
    </div>
  )
}
