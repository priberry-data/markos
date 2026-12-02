'use client'
// The Cmd/Ctrl+K palette (Slice 5b-1, D48): go anywhere, search your asks, work, decisions, drafts, products and team, or Pause.
//
// Focus stays in the palette's one input while it is open; the list is moved with the arrow keys
// through aria-activedescendant, so no card on the page underneath ever takes focus from here (the
// Review keys act on a focused card). It renders nothing until opened, and it fetches only after a
// 200 ms pause in typing, for 2 characters or more. It never approves, sends, posts or resumes.
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import type { SearchResult } from '@/lib/company/search'
import {
  MARKED_NOTE, SEARCH_DELAY_MS, closesPalette, commands, filterCommands, moveActive, paletteHint, paletteKey, platformOf, searchable,
  type PaletteCommand, type PaletteState, type Platform,
} from '@/lib/ui/palette'

type Row = { id: string; label: string; detail: string; href?: string; action?: 'pause'; marked?: boolean }

const fromCommand = (c: PaletteCommand): Row => ({ id: `c:${c.id}`, label: c.label, detail: c.group, href: c.href, action: c.action })
const fromResult = (r: SearchResult): Row => ({ id: `r:${r.kind}:${r.id}`, label: r.title, detail: r.detail, href: r.href, marked: r.marked })

export function Palette({ state }: { state: PaletteState }) {
  const router = useRouter()
  const listId = useId()
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const [activeRaw, setActive] = useState(0)
  // The last answer from the server, with the words it answered. Shown only while those are still
  // the words typed, so an older answer never stands in for a newer query.
  const [answer, setAnswer] = useState<{ q: string; results: SearchResult[] }>({ q: '', results: [] })
  const input = useRef<HTMLInputElement>(null)
  const before = useRef<HTMLElement | null>(null)
  const isOpen = useRef(false)
  useEffect(() => { isOpen.current = open }, [open])

  const close = useCallback((restore: boolean) => {
    isOpen.current = false
    setOpen(false)
    setQ('')
    setAnswer({ q: '', results: [] })
    setActive(0)
    const el = before.current
    before.current = null
    // Back to where you were, only when nothing was opened (Escape); never onto a page you left.
    if (restore && el && document.contains(el)) el.focus()
  }, [])

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (!paletteKey({ key: e.key, metaKey: e.metaKey, ctrlKey: e.ctrlKey, altKey: e.altKey, shiftKey: e.shiftKey, isComposing: e.isComposing }, platformOf(navigator.userAgent))) return
      e.preventDefault()
      if (isOpen.current) { close(true); return }
      before.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
      setOpen(true)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [close])

  useEffect(() => { if (open) input.current?.focus() }, [open])

  // Search on the server after a pause in typing; an older answer never replaces a newer one.
  useEffect(() => {
    if (!open || !searchable(q)) return
    const ctl = new AbortController()
    const asked = q.trim()
    const t = setTimeout(() => {
      fetch(`/api/search?q=${encodeURIComponent(asked)}`, { signal: ctl.signal })
        .then(r => (r.ok ? r.json() : { results: [] }))
        .then((b: { results?: SearchResult[] }) => { if (!ctl.signal.aborted) setAnswer({ q: asked, results: b.results ?? [] }) })
        .catch(() => { if (!ctl.signal.aborted) setAnswer({ q: asked, results: [] }) })
    }, SEARCH_DELAY_MS)
    return () => { clearTimeout(t); ctl.abort() }
  }, [q, open])

  const current = open && searchable(q) && answer.q === q.trim()
  const found = useMemo(() => (current ? answer.results : []), [current, answer])
  const searching = open && searchable(q) && !current
  const rows = useMemo<Row[]>(() => [
    ...filterCommands(commands(state), q).map(fromCommand),
    ...found.map(fromResult),
  ], [state, q, found])

  // The highlighted row, kept inside the list as it changes (computed, not stored).
  const active = rows.length ? Math.min(activeRaw, rows.length - 1) : 0

  async function choose(row: Row | undefined) {
    if (!row) return
    if (row.action === 'pause') {
      close(false)
      const res = await fetch('/api/controls/pause', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
      if (!res.ok) { toast.error('That didn’t work. Try again.'); return }
      toast.success('Paused. Press Resume when you want the team to work again.')
      router.refresh()
      return
    }
    if (row.href) {
      close(false)
      router.push(row.href)
    }
  }

  if (!open) return null
  const platform: Platform = platformOf(navigator.userAgent)
  const activeId = rows[active] ? `${listId}-${active}` : undefined
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 px-4 pt-[12vh]" onMouseDown={e => { if (e.target === e.currentTarget) close(true) }}>
      <div role="dialog" aria-modal="true" aria-label="Go to or search" className="w-full max-w-xl overflow-hidden rounded-2xl border border-mk-line bg-mk-card shadow-xl">
        <input
          ref={input}
          type="text"
          role="combobox"
          aria-expanded="true"
          aria-controls={listId}
          aria-activedescendant={activeId}
          aria-autocomplete="list"
          value={q}
          onChange={e => { setQ(e.target.value); setActive(0) }}
          onKeyDown={e => {
            if (closesPalette({ key: e.key, isComposing: e.nativeEvent.isComposing })) { e.preventDefault(); close(true); return }
            // Focus stays here: Tab never leaves the palette.
            if (e.key === 'Tab') { e.preventDefault(); return }
            if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key) && !e.nativeEvent.isComposing) {
              if ((e.key === 'Home' || e.key === 'End') && q) return
              e.preventDefault()
              setActive(moveActive(active, rows.length, e.key))
              return
            }
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); void choose(rows[active]) }
          }}
          placeholder="Go to a page, or search asks, drafts and the team"
          className="w-full border-b border-mk-line bg-transparent px-4 py-3 text-mk-text placeholder:text-mk-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-mk-accent"
        />
        <ul id={listId} role="listbox" aria-label="Places and results" className="max-h-[55vh] overflow-y-auto py-1">
          {rows.map((r, i) => (
            <li
              key={r.id}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === active}
              onMouseEnter={() => setActive(i)}
              onMouseDown={e => { e.preventDefault(); void choose(r) }}
              className={`flex cursor-pointer items-baseline justify-between gap-3 px-4 py-2 ${i === active ? 'bg-mk-bg' : ''}`}
            >
              <span className="min-w-0 truncate text-mk-text">{r.label}</span>
              <span className="shrink-0 text-xs text-mk-muted">{r.marked ? `${r.detail} · ${MARKED_NOTE}` : r.detail}</span>
            </li>
          ))}
          {rows.length === 0 && <li className="px-4 py-3 text-sm text-mk-muted">{searching ? 'Searching…' : 'Nothing matches.'}</li>}
        </ul>
        <p className="border-t border-mk-line px-4 py-2 text-xs text-mk-muted">
          {paletteHint(platform)} opens and closes this · ↑ ↓ to move · Enter to open · Esc to close. It never sends anything to the team.
        </p>
      </div>
    </div>
  )
}
