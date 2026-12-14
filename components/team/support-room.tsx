'use client'

// Support's room (Slice 6b-1): Paste an email, and each message's card. A reply leaves only from
// your own mail app: Send from my mail app opens a mailto: link (lib/ui/mailto.ts) in your browser,
// and MarkOS only asks you afterwards whether you sent it. Every button here is a founder click.
import { useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import type { SupportCard, SupportView } from '@/lib/ui/support-view'
import { mailtoFor, PASTE_BODY } from '@/lib/ui/mailto'
import { AI_LINE_REMOVED, hasAiLine } from '@/lib/company/support/clean-out'
import { CalendarDownload } from '@/components/today/calendar-file'

const card = 'rounded-2xl border border-mk-line bg-mk-card px-5 py-4'
const btn = 'rounded-lg border border-mk-control-line px-3 py-2 text-sm text-mk-text hover:border-mk-accent disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-mk-accent'
const primary = 'rounded-lg bg-mk-accent px-3 py-2 text-sm font-medium text-white hover:bg-mk-accent-strong disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-mk-accent'
const input = 'w-full rounded-lg border border-mk-control-line bg-mk-bg px-3 py-2 text-mk-text focus-visible:outline-2 focus-visible:outline-mk-accent'
const linkCls = 'rounded font-medium text-mk-accent-soft underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-mk-accent'

async function post(body: Record<string, unknown>): Promise<{ text?: string }> {
  const res = await fetch('/api/support', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const out = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(out.error ?? 'Something went wrong')
  return out
}

export function SupportRoom({ view, bugCategories, bugPages }: { view: SupportView; bugCategories: readonly string[]; bugPages: readonly string[] }) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [productId, setProductId] = useState(view.products[0]?.id ?? '')

  async function run(body: Record<string, unknown>, done?: string) {
    setBusy(true)
    try {
      const out = await post(body)
      if (out.text || done) toast.success(out.text ?? done!)
      router.refresh()
      return true
    } catch (err) { toast.error((err as Error).message); return false } finally { setBusy(false) }
  }

  return (
    <div className="space-y-6">
      <div className={`${card} space-y-2`}>
        {view.providerWarning && <p data-provider-warning className="text-mk-warn">{view.providerWarning}</p>}
        <p className="text-sm text-mk-body">{view.privacyLine}</p>
        <p className="text-sm text-mk-muted">Replies leave only from your own mail app: MarkOS never sends one. <Link href="/settings#connections" className={linkCls}>Connect an inbox</Link> in Settings, or paste an email here.</p>
        {view.products.map(p => p.waitingLine && <p key={p.id} className="text-sm text-mk-muted">{p.name}: {p.waitingLine}</p>)}
      </div>

      {view.products.length > 0 && (
        <form className={`${card} space-y-3`} autoComplete="off" onSubmit={async e => {
          e.preventDefault()
          const f = e.currentTarget
          const v = (n: string) => (f.elements.namedItem(n) as HTMLInputElement | HTMLTextAreaElement).value
          if (await run({ action: 'paste', productId, from: v('from'), subject: v('subject'), text: v('text') })) f.reset()
        }}>
          <h3 className="font-medium text-mk-text">Paste an email</h3>
          {view.products.length > 1 && (
            <label className="block text-sm text-mk-body">Product
              <select className={input} value={productId} onChange={e => setProductId(e.target.value)}>
                {view.products.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </label>
          )}
          <label className="block text-sm text-mk-body">The customer’s email address<input name="from" type="email" required className={input} /></label>
          <label className="block text-sm text-mk-body">Subject<input name="subject" className={input} /></label>
          <label className="block text-sm text-mk-body">The email’s text<textarea name="text" required rows={6} className={input} /></label>
          <button type="submit" disabled={busy} className={primary}>Paste and sort</button>
        </form>
      )}

      {view.cards.length === 0
        ? <p className={`${card} text-mk-body`}>No customer messages yet.</p>
        : <ul className="space-y-3">{view.cards.map(c => <li key={c.id}><MessageCard c={c} busy={busy} run={run} bugCategories={bugCategories} bugPages={bugPages} /></li>)}</ul>}
    </div>
  )
}

function MessageCard({ c, busy, run, bugCategories, bugPages }: {
  c: SupportCard; busy: boolean; run: (body: Record<string, unknown>, done?: string) => Promise<boolean>; bugCategories: readonly string[]; bugPages: readonly string[]
}) {
  const [editing, setEditing] = useState(false)
  const [filing, setFiling] = useState(false)
  const [subject, setSubject] = useState(c.draftSubject ?? '')
  const [body, setBody] = useState(c.draftBody ?? '')

  async function openMail() {
    if (!c.draftBody) return
    if (!hasAiLine(c.draftBody) && !confirm(AI_LINE_REMOVED)) return
    const link = mailtoFor({ to: c.from, subject: c.draftSubject ?? '', body: c.draftBody })
    if (!link) { toast.error('That address can’t go in a mail link. Copy the reply instead.'); return }
    if (link.pasteBody) {
      try { await navigator.clipboard.writeText(c.draftBody); toast.success(PASTE_BODY) } catch { toast.error('Copy the reply below, then paste it into the email.') }
    }
    // Your click opens your own mail app; MarkOS only notes it, to ask whether you sent it.
    window.location.href = link.href
    await run({ action: 'opened', id: c.id })
  }

  return (
    <article className={`${card} space-y-3`} data-support-card={c.state}>
      <header className="space-y-1">
        <p className="font-medium text-mk-text">{c.title}{c.injected && <span className="sr-only"> (marked)</span>}</p>
        <p className="text-sm text-mk-muted">
          {c.product} · from {c.from} · {new Date(c.receivedAt).toLocaleString()}
          {c.urgency === 'high' && ' · urgent'}
          {c.reason && ` · ${c.reason}`}
        </p>
        {c.deadline && (
          <p className="flex flex-wrap items-center gap-2">
            <span data-deadline className="inline-block rounded-full border border-mk-warn px-2 py-0.5 text-sm text-mk-warn">{c.deadline}</span>
            {/* Slice 7c-1 (D106): the reply-by date as a calendar file, with no name or subject in it. */}
            {c.state !== 'handled' && c.state !== 'erased' && <CalendarDownload href={`/api/calendar/file?event=privacy:${c.id}`} className="text-sm text-mk-accent-soft underline-offset-4 hover:underline">Add to calendar</CalendarDownload>}
          </p>
        )}
      </header>

      <details>
        <summary className="cursor-pointer text-sm text-mk-body">The customer’s message{c.subject ? `: ${c.subject}` : ''}</summary>
        <p className="mt-2 whitespace-pre-wrap text-sm text-mk-body">{c.text}</p>
        {c.attachments.length > 0 && <p className="mt-1 text-sm text-mk-muted">Attachments (never opened): {c.attachments.join(', ')}</p>}
      </details>

      {c.state === 'triaged' && c.draftBody && (
        <div className="space-y-2">
          {c.removed.length > 0 && <p className="text-sm text-mk-muted">Code removed from the draft: {c.removed.join(', ')}.</p>}
          {c.flags.map(f => <p key={f} className="text-sm text-mk-warn">{f}</p>)}
          {editing ? (
            <form className="space-y-2" onSubmit={async e => { e.preventDefault(); if (await run({ action: 'edit', id: c.id, subject, body }, 'Saved')) setEditing(false) }}>
              <input className={input} value={subject} onChange={e => setSubject(e.target.value)} aria-label="Subject" />
              <textarea className={input} rows={8} value={body} onChange={e => setBody(e.target.value)} aria-label="Reply" />
              <div className="flex gap-2"><button type="submit" disabled={busy} className={primary}>Save</button><button type="button" className={btn} onClick={() => setEditing(false)}>Cancel</button></div>
            </form>
          ) : (
            <div className="rounded-lg border border-mk-line bg-mk-bg px-4 py-3">
              <p className="text-sm font-medium text-mk-text">{c.draftSubject}</p>
              <p className="mt-1 whitespace-pre-wrap text-sm text-mk-body">{c.draftBody}</p>
            </div>
          )}
          {c.openedMail ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm text-mk-body">Did you send it?</span>
              <button type="button" disabled={busy} className={primary} onClick={() => run({ action: 'sent', id: c.id }, 'Marked as sent')}>Yes, done</button>
              <button type="button" disabled={busy} className={btn} onClick={() => run({ action: 'notyet', id: c.id })}>Not yet</button>
            </div>
          ) : !editing && (
            <div className="flex flex-wrap gap-2">
              <button type="button" disabled={busy} className={primary} onClick={openMail}>Send from my mail app</button>
              <button type="button" disabled={busy} className={btn} onClick={async () => { try { await navigator.clipboard.writeText(c.draftBody ?? ''); toast.success('Copied the reply') } catch { toast.error('Couldn’t copy') } }}>Copy the reply</button>
              <button type="button" disabled={busy} className={btn} onClick={() => setEditing(true)}>Edit</button>
              <button type="button" disabled={busy} className={btn} onClick={() => run({ action: 'self', id: c.id }, 'Marked as handled')}>I’ll handle it</button>
            </div>
          )}
        </div>
      )}
      {c.state === 'set_aside' && c.text && (
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={busy} className={btn} onClick={() => run({ action: 'sort', id: c.id }, 'Back in line')}>Sort it</button>
          <button type="button" disabled={busy} className={btn} onClick={() => run({ action: 'self', id: c.id }, 'Marked as handled')}>I’ll handle it</button>
        </div>
      )}
      {c.state === 'handled' && <p className="text-sm text-mk-muted">{c.handledHow === 'sent' ? 'You sent a reply.' : 'You handled it.'}</p>}

      <div className="flex flex-wrap gap-2 border-t border-mk-line pt-3">
        <button type="button" disabled={busy} className={btn} onClick={() => setFiling(!filing)}>File as a bug</button>
        <button type="button" disabled={busy} className={btn} onClick={() => {
          if (confirm(`Erase every message from ${c.from}? Their text, drafts and AI records go, and mail from them dated before now is never kept again. Backups made before now still hold their drafts and subjects; if you restore one, MarkOS erases them again.`)) void run({ action: 'erase', productId: c.productId, from: c.from })
        }}>Erase this person’s messages</button>
      </div>
      {filing && (
        <form className="space-y-2" onSubmit={async e => {
          e.preventDefault()
          const f = e.currentTarget
          const v = (n: string) => (f.elements.namedItem(n) as HTMLInputElement | HTMLSelectElement).value
          if (await run({ action: 'bug', id: c.id, title: v('title'), category: v('category'), page: v('page') }, 'Filed as a bug')) setFiling(false)
        }}>
          <label className="block text-sm text-mk-body">In your words, what is wrong<input name="title" required className={input} /></label>
          <label className="block text-sm text-mk-body">Kind<select name="category" className={input}>{bugCategories.map(x => <option key={x}>{x}</option>)}</select></label>
          <label className="block text-sm text-mk-body">Page<select name="page" className={input}>{bugPages.map(x => <option key={x}>{x}</option>)}</select></label>
          <button type="submit" disabled={busy} className={primary}>File it</button>
        </form>
      )}
    </article>
  )
}
