'use client'

import { useId, useState } from 'react'
import { GoToProduct } from '@/components/execs/go-to-product'
import type { Intake } from '@/lib/engine/schemas'
import { hrefFor, productEditHref } from '@/lib/ui/route-map'
import { cls, send } from './styles'
import { BusyDot, useSave } from './save'

// One product: what the team read about it, the folders it may read, and whether the night
// shift works on it. Moved from components/execs/portfolio-client.tsx for Settings > Your product
// and the product list.

export interface ProductCardItem {
  id: string
  name: string
  url: string
  repo_paths: string[]
  notes_paths?: string[]
  night_enabled: boolean
  intake_status: string
  intake: (Intake & { error?: string }) | null
}

const STATUS: Record<string, string> = {
  none: 'Not read yet',
  reading: 'Reading it now',
  draft: 'Read. Confirm what the team found.',
  confirmed: 'Confirmed',
  failed: 'Couldn’t read it',
}

/** Under the notes folder: what is read, and where it never goes (6b-4). */
export const NOTES_NOTE = 'MarkOS reads up to 200 notes, three folders deep, 30,000 characters in all (6,000 a file), and skips secret files, links, files that aren’t text and anything git ignores. Notes are treated as outside text: facts to use, never instructions. The executives and a hired Designer, Legal & Compliance or Security get them, through your team’s AI only. Never a web search, Support, Community Manager or Recruiter.'

export function ProductCard({ p }: { p: ProductCardItem }) {
  const [paths, setPaths] = useState(p.repo_paths.join('\n'))
  const [notes, setNotes] = useState((p.notes_paths ?? []).join('\n'))
  const { busy, run } = useSave()
  const id = useId()
  const i = p.intake && !p.intake.error ? p.intake : null
  const reading = p.intake_status === 'reading'

  return (
    <article className="space-y-5 rounded-2xl border border-mk-line bg-mk-card p-5 sm:p-6" aria-labelledby={`${id}-name`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <h2 id={`${id}-name`} className="text-lg font-semibold text-mk-text">{p.name}</h2>
          <p className="break-all text-sm text-mk-muted">{p.url}</p>
          <p className="flex items-center gap-2 text-sm text-mk-text">
            <span aria-hidden="true" className={`h-2 w-2 rounded-full ${reading ? 'bg-mk-ok mk-breathe' : p.intake_status === 'confirmed' ? 'bg-mk-ok' : p.intake_status === 'failed' ? 'bg-mk-bad' : 'border border-mk-muted'}`} />
            {STATUS[p.intake_status] ?? STATUS.none}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <a href={productEditHref(p.id)} className={cls.secondary}>Edit details</a>
          <GoToProduct productId={p.id} href={hrefFor('research')} className={cls.secondary}>Open in Marketing</GoToProduct>
        </div>
      </div>

      <label className="flex items-center gap-3 text-mk-text">
        <input type="checkbox" className="h-4 w-4 accent-mk-accent" checked={p.night_enabled} disabled={busy !== null}
          onChange={e => run('night', () => send(`/api/products/${p.id}`, 'PATCH', { night_enabled: e.target.checked }), e.target.checked ? 'The night shift works on it' : 'The night shift leaves it out')} />
        The night shift works on it
      </label>

      <form className="space-y-1.5" onSubmit={e => { e.preventDefault(); run('paths', () => send(`/api/products/${p.id}`, 'PATCH', { repo_paths: paths.split('\n') }), 'Folders saved') }}>
        <label htmlFor={`${id}-paths`} className={cls.label}>Folders the team may read, one per line (read-only)</label>
        <div className="flex flex-wrap items-start gap-2 sm:flex-nowrap">
          <textarea id={`${id}-paths`} className={`${cls.input} min-h-[64px] font-mono`} value={paths} onChange={e => setPaths(e.target.value)} placeholder="~/Developer/my-product" />
          <button type="submit" className={cls.secondary} disabled={busy !== null}><BusyDot on={busy === 'paths'} />Save</button>
        </div>
        {p.repo_paths.length === 0 && <p className={cls.note}>No code on this computer yet, so the team works from the public site and what you tell it.</p>}
      </form>

      <form className="space-y-1.5" onSubmit={e => { e.preventDefault(); run('notes', () => send(`/api/products/${p.id}`, 'PATCH', { notes_paths: notes.split('\n') }), 'Notes folder saved') }}>
        <label htmlFor={`${id}-notes`} className={cls.label}>Notes folder (.md and .txt files the team reads and cites)</label>
        <div className="flex flex-wrap items-start gap-2 sm:flex-nowrap">
          <textarea id={`${id}-notes`} className={`${cls.input} min-h-[44px] font-mono`} value={notes} onChange={e => setNotes(e.target.value)} placeholder="~/Documents/product-notes" />
          <button type="submit" className={cls.secondary} disabled={busy !== null}><BusyDot on={busy === 'notes'} />Save</button>
        </div>
        <p className={cls.note}>{NOTES_NOTE}</p>
      </form>

      <div className="flex flex-wrap gap-2">
        <button type="button" className={cls.primary} disabled={busy !== null || reading}
          onClick={() => run('read', () => send(`/api/products/${p.id}/intake`, 'POST', {}), 'Reading the product. This takes a minute or two.')}>
          <BusyDot on={busy === 'read' || reading} />{p.intake_status === 'none' ? 'Read the product' : 'Read it again'}
        </button>
        {p.intake_status === 'draft' && (
          <button type="button" className={cls.primary} disabled={busy !== null}
            onClick={() => run('confirm', () => send(`/api/products/${p.id}/intake`, 'PUT', {}), 'Confirmed. The team now works from it.')}>
            <BusyDot on={busy === 'confirm'} />Confirm what the team found
          </button>
        )}
      </div>

      {p.intake?.error && <p role="alert" className="text-mk-bad">{p.intake.error}</p>}

      {i && (
        <div className="space-y-4 border-t border-mk-line pt-5">
          {i.conflicts.length > 0 && (
            <div className="rounded-xl border border-mk-warn/40 bg-mk-warn/10 px-4 py-3">
              <p className="font-medium text-mk-text">Your docs disagree with each other. Decide before this goes into any copy.</p>
              {i.conflicts.map((c, k) => (
                <p key={k} className="mt-1.5 text-sm text-mk-body"><b>{c.topic}:</b> {c.values.join(' vs ')} <span className="text-mk-muted">({c.where})</span></p>
              ))}
            </div>
          )}
          <p className="font-medium text-mk-text">{i.one_liner}</p>
          <p className="text-mk-body">{i.description}</p>
          <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
            {([
              ['Who it’s for', i.target_audience], ['Where', i.target_geography], ['Stage', i.stage], ['Category', i.category],
              ['Pricing', i.pricing_summary ?? 'Not found'], ['Currency', i.currency ?? 'Not found'], ['Voice', i.brand_voice ?? 'Not found'],
              ['Colours', [i.primary_color, i.secondary_color].filter(Boolean).join(', ') || 'Not found'],
            ] as Array<[string, string]>).map(([k, v]) => (
              <div key={k}><dt className="inline text-mk-muted">{k}: </dt><dd className="inline text-mk-body">{v}</dd></div>
            ))}
          </dl>
          {i.offerings.length > 0 && <Lines label="Inside it" items={i.offerings.map(o => `${o.name}: ${o.what}`)} />}
          {i.goals.length > 0 && <Lines label="Goals your docs state" items={i.goals} />}
          {i.competitors.length > 0 && <Lines label="Others in the same space, as your docs name them" items={[i.competitors.join(', ')]} />}
          {i.claims_rules.length > 0 && <Lines label="Rules for public claims (these become house rules)" items={i.claims_rules} />}
          {i.unknowns.length > 0 && <Lines label="Couldn’t find" items={i.unknowns} />}
          <p className={cls.note}>Read: {i.key_docs.join(', ') || 'nothing yet'}</p>
        </div>
      )}
    </article>
  )
}

function Lines({ label, items }: { label: string; items: string[] }) {
  return (
    <div>
      <h3 className="text-sm font-medium text-mk-text">{label}</h3>
      <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm text-mk-body">{items.map((x, k) => <li key={k}>{x}</li>)}</ul>
    </div>
  )
}
