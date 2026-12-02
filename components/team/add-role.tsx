'use client'

// "+ Add a role" (Slice 6a-3, D61–D62): the five roles you can add and the planned AI Engineer.
// "Make the card" asks for a proposal: Myra puts a card in Needs you with the price, and nothing
// joins the team until you click Approve on it. A founder click; the roles are fixed code text.
import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import type { Template } from '@/lib/company/templates'
import type { AddRoleState } from '@/lib/company/hiring'

const card = 'rounded-2xl border border-mk-line bg-mk-card px-5 py-4'

export function AddRole({ roles }: { roles: Array<{ t: Pick<Template, 'key' | 'name' | 'role' | 'looksAt' | 'never' | 'firstWeek' | 'planned'>; state: AddRoleState }> }) {
  const router = useRouter()
  const [busy, setBusy] = useState<string | null>(null)
  async function propose(key: string) {
    setBusy(key)
    try {
      const res = await fetch('/api/team/add', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key }) })
      const out = await res.json().catch(() => ({})) as { error?: string; made?: boolean; state?: AddRoleState }
      if (!res.ok) throw new Error(out.error ?? 'Something went wrong')
      toast.success(out.made ? 'Its card, with the price, is in Needs you on Today.'
        : out.state === 'on_team' ? 'That role is on the team already.' : 'Its card is waiting in Needs you on Today.')
      router.refresh()
    } catch (err) { toast.error((err as Error).message) } finally { setBusy(null) }
  }
  return (
    <ul className="space-y-3">
      {roles.map(({ t, state }) => (
        <li key={t.key} data-role={t.key} className={`${card} space-y-2`}>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 className="font-semibold text-mk-text">{t.name}</h2>
              <p className="text-sm text-mk-muted">{t.role}</p>
            </div>
            {t.planned
              ? <span className="text-sm text-mk-muted">Planned · in a later release</span>
              : state === 'on_team'
                ? <span className="text-sm text-mk-body">On the team</span>
                : state === 'waiting'
                  ? <span className="text-sm text-mk-body">Its card waits in Needs you</span>
                  : (
                    <button type="button" disabled={busy !== null} onClick={() => propose(t.key)}
                      className="rounded-lg bg-mk-accent px-3 py-2 text-sm font-medium text-white hover:bg-mk-accent-strong disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-mk-accent">
                      Make the card
                    </button>
                  )}
          </div>
          {!t.planned && (
            <dl className="grid gap-1 text-sm text-mk-body sm:grid-cols-[10rem_1fr]">
              <dt className="text-mk-muted">What it can look at</dt><dd>{t.looksAt}</dd>
              <dt className="text-mk-muted">What it never does</dt><dd>{t.never}</dd>
              <dt className="text-mk-muted">Its first week</dt><dd>{t.firstWeek}</dd>
            </dl>
          )}
          {t.planned && <p className="text-sm text-mk-body">{t.firstWeek}</p>}
        </li>
      ))}
    </ul>
  )
}
