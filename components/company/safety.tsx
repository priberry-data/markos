'use client'
// Pause, Away and the failed-night banner (design §9). Plain words; the state comes from the
// server (app/(dashboard)/layout.tsx), and every click refreshes it from the database.
import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { Moon, Pause, Play, X } from 'lucide-react'
import type { ControlsView } from '@/lib/company/controls'
import type { NightHealth } from '@/lib/company/night-health'
import type { SupportAlarm } from '@/lib/company/support/alarms'
import Link from 'next/link'

const shortDate = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })

async function call(path: string, body?: unknown): Promise<ControlsView | null> {
  const res = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) })
  const json = await res.json().catch(() => ({}))
  if (!res.ok) { toast.error(json.error ?? 'That didn’t work. Try again.'); return null }
  return json as ControlsView
}

function useControls(initial: ControlsView) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const act = async (path: string, body?: unknown) => {
    setBusy(true)
    try {
      const next = await call(path, body)
      if (next) router.refresh()
      return next
    } finally { setBusy(false) }
  }
  return { state: initial, busy, act }
}

/** Counts this page load as a visit (only this POST does, never a page GET). */
export function Presence({ initial }: { initial: ControlsView }) {
  const router = useRouter()
  const sent = useRef(false)
  useEffect(() => {
    if (sent.current) return
    sent.current = true
    fetch('/api/presence', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: location.pathname }) })
      .then(r => (r.ok ? r.json() : null))
      .then((s: ControlsView | null) => { if (s && (s.kind !== initial.kind || s.held !== initial.held)) router.refresh() })
      .catch(() => {})
  }, [initial.kind, initial.held, router])
  return null
}

/** The header: Pause / Resume, Away until…, Release (n) held sends. */
export function CompanyControls({ initial }: { initial: ControlsView }) {
  const { state, busy, act } = useControls(initial)
  const [picking, setPicking] = useState(false)
  const [date, setDate] = useState('')
  // Unique per copy: the nav renders one for phones and one for wider screens.
  const dateId = useId()
  const paused = state.kind === 'paused'
  const btn = 'px-2.5 py-1 rounded-lg text-sm border border-mk-control-line text-mk-text hover:bg-mk-line transition-colors disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-mk-accent'

  return (
    <div data-surface="stop-controls" className="flex flex-wrap items-center gap-1.5">
      {state.held > 0 && (
        <button className={`${btn} text-mk-warn`} disabled={busy} onClick={() => act('/api/controls/release')}>
          Release {state.held} held send{state.held === 1 ? '' : 's'}
        </button>
      )}
      {state.kind === 'away' && state.until ? (
        <button className={btn} disabled={busy} onClick={() => act('/api/controls/away', { until: null })} title="End Away now">
          Away until {shortDate(state.until)} · End Away
        </button>
      ) : picking ? (
        // Stacked, so it fits the sidebar's narrow foot: the label, then the date, then Set and Cancel.
        <form className="flex w-full flex-wrap items-center gap-1.5" onSubmit={async e => {
          e.preventDefault()
          if (!date) return
          // The end of the chosen day, on this computer.
          const until = new Date(`${date}T23:59:59`)
          if (await act('/api/controls/away', { until: until.toISOString() })) setPicking(false)
        }}>
          <label className="basis-full text-sm text-mk-text" htmlFor={dateId}>Away until</label>
          <input id={dateId} type="date" value={date} onChange={e => setDate(e.target.value)} required
            className="min-w-0 basis-full rounded-lg border border-mk-control-line bg-mk-card px-2 py-1 text-sm text-mk-text focus-visible:outline-2 focus-visible:outline-mk-accent" />
          <button className={btn} disabled={busy || !date} type="submit">Set</button>
          <button className={btn} type="button" onClick={() => setPicking(false)}>Cancel</button>
        </form>
      ) : (
        <button className={btn} disabled={busy} onClick={() => setPicking(true)} title="Hold every send and keep the nights small until a date">
          <Moon className="inline w-3.5 h-3.5 mr-1 -mt-0.5" aria-hidden="true" />Away…
        </button>
      )}
      {/* Paused says so in words, not only by colour. */}
      {paused && <span className="inline-flex items-center gap-1.5 text-sm text-mk-text"><span aria-hidden="true" className="h-2 w-2 rounded-full bg-mk-warn" />Paused</span>}
      <button className={btn} disabled={busy}
        onClick={() => act(paused ? '/api/controls/resume' : '/api/controls/pause')}
        title={paused ? 'Let AI work and sends start again' : 'Stop every AI call and hold every send'}>
        {paused ? <><Play className="inline w-3.5 h-3.5 mr-1 -mt-0.5" aria-hidden="true" />Resume</> : <><Pause className="inline w-3.5 h-3.5 mr-1 -mt-0.5" aria-hidden="true" />Pause</>}
      </button>
    </div>
  )
}

const DISMISS = 'markos:night-banner:'

// Dismissed banners live in localStorage (per browser). A tiny external store, read with
// useSyncExternalStore: the server render and the first client render agree (hidden), then the
// client reads the saved choice, with no setState inside an effect. A private window that
// refuses localStorage still hides the banner until the page reloads.
const dismissedHere = new Set<string>()
const listeners = new Set<() => void>()

function dismissed(key: string): boolean {
  if (dismissedHere.has(key)) return true
  try { return localStorage.getItem(DISMISS + key) === '1' } catch { return false }
}

function dismiss(key: string) {
  dismissedHere.add(key)
  try { localStorage.setItem(DISMISS + key, '1') } catch { /* private window: it comes back on reload */ }
  for (const l of listeners) l()
}

function subscribe(onChange: () => void) {
  listeners.add(onChange)
  // A dismissal in another tab hides it here too.
  const onStorage = (e: StorageEvent) => { if (!e.key || e.key.startsWith(DISMISS)) onChange() }
  window.addEventListener('storage', onStorage)
  return () => { listeners.delete(onChange); window.removeEventListener('storage', onStorage) }
}

/** Above every page: Paused or Away, and last night's shift when it needs you. */
export function SafetyBanners({ initial, night, support = [] }: { initial: ControlsView; night: NightHealth | null; support?: SupportAlarm[] }) {
  const { state, busy, act } = useControls(initial)
  // Hidden on the server and until hydrated, so a banner the founder dismissed doesn't flash back.
  const hidden = useSyncExternalStore(subscribe, () => (night ? dismissed(night.key) : true), () => true)

  const row = 'mx-4 mt-3 px-4 py-2.5 rounded-xl border text-sm flex flex-wrap items-center gap-3 md:mx-6'
  const link = 'text-sm font-medium underline underline-offset-4 disabled:opacity-50 rounded focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-mk-accent'
  return (
    <>
      {state.kind === 'paused' && (
        <div role="status" className={`${row} border-mk-warn/40 bg-mk-warn/10 text-mk-text`}>
          <span className="flex-1"><b>Paused.</b> No AI work runs and nothing is sent until you press Resume.</span>
          <button className={`${link} text-mk-text`} disabled={busy} onClick={() => act('/api/controls/resume')}>Resume</button>
        </div>
      )}
      {state.kind === 'away' && state.until && (
        <div role="status" className={`${row} border-mk-line bg-mk-card text-mk-text`}>
          <span className="flex-1"><b>Away until {shortDate(state.until)}.</b> Nothing is sent, and the night shift only does its checks and the brief.</span>
          <button className={link} disabled={busy} onClick={() => act('/api/controls/away', { until: null })}>End Away</button>
        </div>
      )}
      {state.kind !== 'paused' && state.held > 0 && (
        <div role="status" className={`${row} border-mk-warn/40 bg-mk-card text-mk-text`}>
          <span className="flex-1"><b>Held:</b> {state.held} approved send{state.held === 1 ? ' is' : 's are'} held. Nothing goes out until you release {state.held === 1 ? 'it' : 'them'}.</span>
          <button className={link} disabled={busy} onClick={() => act('/api/controls/release')}>Release</button>
        </div>
      )}
      {/* Support's alarms (6b-2, D78): code's words only, never a customer's. */}
      {support.map(a => (
        <div key={a.key} role="status" data-support-alarm className={`${row} border-mk-warn/40 bg-mk-card text-mk-text`}>
          <span className="flex-1">{a.text} · <Link href={a.href} className={link}>{a.link}</Link></span>
        </div>
      ))}
      {night && !hidden && (
        <div role="alert" className={`${row} ${night.status === 'late' ? 'border-mk-line bg-mk-card' : 'border-mk-bad/40 bg-mk-bad/10'} text-mk-text`}>
          <span className="flex-1">{night.message}</span>
          <button aria-label="Dismiss" className="p-1 rounded text-mk-muted hover:text-mk-text focus-visible:outline-2 focus-visible:outline-mk-accent" onClick={() => dismiss(night.key)}><X className="w-4 h-4" aria-hidden="true" /></button>
        </div>
      )}
    </>
  )
}
