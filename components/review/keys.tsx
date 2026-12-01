'use client'

// Review's keys (Slice 5a-4, D42). J/K or the arrows move between cards; A, E, C, R, S and X act
// on the focused card through the same routes and buttons a click uses (lib/ui/review-keys.ts
// decides). No key sends anything to a person.
import { useEffect, useState, type ReactNode } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { KEY_STRIP, bulkResultLine, reviewKey, type ReviewCard } from '@/lib/ui/review-keys'

const CARD = '[data-review-card]'
const SEEN = 'markos:review-keys-seen'

const cards = () => Array.from(document.querySelectorAll<HTMLElement>(CARD))
const cardOf = (el: Element | null) => (el?.closest(CARD) as HTMLElement | null) ?? null
const infoOf = (el: HTMLElement): ReviewCard => ({ kind: (el.dataset.kind ?? 'post') as ReviewCard['kind'], batchable: el.dataset.batchable === '1' })
const route = (el: HTMLElement) => `/api/items/${el.dataset.kind === 'outreach' ? 'outreach' : 'content'}/${el.dataset.id}`
const LIST = '[data-review-list]'
/** At least partly inside the window: a card scrolled out of sight is never approved or selected by a key. */
const onScreen = (el: HTMLElement) => {
  const r = el.getBoundingClientRect()
  return r.bottom > 0 && r.right > 0 && r.top < window.innerHeight && r.left < window.innerWidth
}

async function post(url: string, body: Record<string, unknown>) {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const out = await res.json().catch(() => ({}))
  if (!res.ok) throw Object.assign(new Error(out.error ?? 'Something went wrong'), { status: res.status })
  return out
}

export function ReviewKeys({ children }: { children: ReactNode }) {
  const router = useRouter()
  const [selected, setSelected] = useState<string[]>([])
  const [stripOpen, setStripOpen] = useState(false)

  useEffect(() => {
    // The key strip is shown open once, then sits under "Keys".
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reading browser-only state once, after hydration
    try { if (!localStorage.getItem(SEEN)) { setStripOpen(true); localStorage.setItem(SEEN, '1') } } catch { /* no storage: stays closed */ }
  }, [])

  useEffect(() => {
    for (const el of cards()) el.dataset.selected = selected.includes(el.dataset.id ?? '') ? 'true' : 'false'
  }, [selected])

  useEffect(() => {
    const failed = (err: unknown) => {
      toast.error((err as Error).message)
      if ((err as { status?: number }).status === 409) router.refresh()
    }
    const onKey = (e: KeyboardEvent) => {
      const active = document.activeElement as HTMLElement | null
      const card = cardOf(active)
      const action = reviewKey({
        key: e.key, metaKey: e.metaKey, ctrlKey: e.ctrlKey, altKey: e.altKey, shiftKey: e.shiftKey,
        isComposing: e.isComposing, defaultPrevented: e.defaultPrevented, tagName: active?.tagName, isContentEditable: active?.isContentEditable,
        repeat: e.repeat, inList: !!active?.closest(LIST), cardVisible: !!card && onScreen(card),
      }, card ? infoOf(card) : null)
      if (!action) return
      e.preventDefault()
      if (action === 'next' || action === 'previous') {
        const list = cards()
        if (!list.length) return
        const at = card ? list.indexOf(card) : -1
        const to = action === 'next' ? Math.min(at + 1, list.length - 1) : Math.max(at - 1, 0)
        list[at === -1 ? 0 : to].focus()
        return
      }
      if (!card) return
      const id = card.dataset.id ?? ''
      if (action === 'edit' || action === 'changes' || action === 'reject') {
        card.querySelector<HTMLButtonElement>(`[data-key="${action}"]`)?.click()
        return
      }
      if (action === 'select') {
        setSelected(s => s.includes(id) ? s.filter(x => x !== id) : [...s, id])
        return
      }
      if (action === 'snooze') {
        post(route(card), { action: 'snooze' }).then(() => { toast.success('Snoozed until tomorrow'); router.refresh() }, failed)
        return
      }
      // approve: the single route, at the version on screen. Undo sends it back to draft until it goes out.
      post(route(card), { action: 'approve', version: card.dataset.version }).then(() => {
        toast.success('Approved', {
          action: { label: 'Undo', onClick: () => { post(route(card), { action: 'draft' }).then(() => { toast.success('Back to draft'); router.refresh() }, failed) } },
        })
        setSelected(s => s.filter(x => x !== id))
        router.refresh()
      }, failed)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [router])

  async function approveSelected() {
    const items = cards().filter(el => selected.includes(el.dataset.id ?? '')).map(el => ({ id: el.dataset.id, version: el.dataset.version, product: el.dataset.product }))
    if (!items.length || !confirm(`Approve the ${items.length} selected posts? Approving is your OK to publish: X and LinkedIn posts go out at their scheduled times if those accounts are connected.`)) return
    try {
      const out = await post('/api/items/content/bulk', { items })
      toast.success(bulkResultLine(out))
      setSelected([])
      router.refresh()
    } catch (err) { toast.error((err as Error).message) }
  }

  return (
    <div data-review-list="" className="space-y-3">
      <details open={stripOpen} onToggle={e => setStripOpen((e.target as HTMLDetailsElement).open)} className="text-sm text-mk-muted">
        <summary className="cursor-pointer select-none hover:text-mk-text">Keys</summary>
        <p className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
          {KEY_STRIP.map(([k, what]) => <span key={k}><kbd className="rounded border border-mk-line px-1.5 text-mk-text">{k}</kbd> {what}</span>)}
        </p>
      </details>
      {selected.length > 0 && (
        <button onClick={approveSelected} className="rounded-lg border border-mk-control-line px-3 py-2 text-sm text-mk-text hover:border-mk-accent focus-visible:outline-2 focus-visible:outline-mk-accent">
          Approve selected ({selected.length})
        </button>
      )}
      {children}
    </div>
  )
}
