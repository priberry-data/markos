'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { cn } from '@/lib/utils'
import { isCurrent, navItems } from '@/lib/ui/nav'
import { CompanyControls } from '@/components/company/safety'
import { ThemeToggle } from '@/components/theme'
import type { ControlsView } from '@/lib/company/controls'

// The one navigation: a sidebar from tablet width up, a top bar below it.
// Today · Asks · Team · Settings, plus Products with a second product (lib/ui/nav.ts).

export interface NavProps {
  productCount: number
  needsYou: number
  aiLabel: string
  nextShift: string
  hold: ControlsView
}

function Logo() {
  return (
    <Link href="/" className="flex items-center gap-2 rounded-lg px-2 py-1 font-semibold text-mk-text focus-visible:outline-2 focus-visible:outline-mk-accent">
      <span aria-hidden="true" className="flex h-7 w-7 items-center justify-center rounded-lg bg-mk-accent-strong text-sm font-bold text-white">M</span>
      MarkOS
    </Link>
  )
}

function Links({ productCount, needsYou, vertical }: { productCount: number; needsYou: number; vertical: boolean }) {
  const pathname = usePathname()
  return (
    <ul className={cn(vertical ? 'space-y-0.5' : 'flex flex-wrap gap-1')}>
      {navItems(productCount).map(item => {
        const on = isCurrent(item, pathname)
        const count = item.key === 'today' ? needsYou : 0
        return (
          <li key={item.key}>
            <Link href={item.href} aria-current={on ? 'page' : undefined}
              className={cn('flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-[15px] transition-colors focus-visible:outline-2 focus-visible:outline-mk-accent',
                on ? 'bg-mk-line/70 font-semibold text-mk-text' : 'text-mk-body hover:bg-mk-line/50 hover:text-mk-text')}>
              {item.label}
              {count > 0 && (
                <span className="min-w-[1.5rem] rounded-full bg-mk-accent-strong px-2 py-0.5 text-center text-xs font-semibold text-white">
                  {count}<span className="sr-only"> need you</span>
                </span>
              )}
            </Link>
          </li>
        )
      })}
    </ul>
  )
}

export function Nav({ productCount, needsYou, aiLabel, nextShift, hold }: NavProps) {
  return (
    <>
      {/* Tablet and up: the sidebar. */}
      <aside data-surface="nav" className="fixed inset-y-0 left-0 z-40 hidden w-56 flex-col border-r border-mk-line bg-mk-card md:flex">
        <div className="px-3 pt-4 pb-5"><Logo /></div>
        <nav aria-label="Main" className="flex-1 px-2">
          <Links productCount={productCount} needsYou={needsYou} vertical />
        </nav>
        <div className="space-y-3 border-t border-mk-line px-4 py-4 text-sm">
          <div>
            <p className="text-mk-muted">Your AI</p>
            <p className="font-medium text-mk-text">{aiLabel}</p>
          </div>
          <p className="text-mk-muted">{nextShift}</p>
          <CompanyControls initial={hold} />
          <ThemeToggle />
        </div>
      </aside>

      {/* Phones: one bar on top, wrapping rather than scrolling sideways. */}
      <header data-surface="nav" className="border-b border-mk-line bg-mk-card px-4 py-2 md:hidden">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Logo />
          <div className="flex flex-wrap items-center gap-1">
            <CompanyControls initial={hold} />
            <ThemeToggle />
          </div>
        </div>
        <nav aria-label="Main" className="mt-2">
          <Links productCount={productCount} needsYou={needsYou} vertical={false} />
        </nav>
      </header>
    </>
  )
}
