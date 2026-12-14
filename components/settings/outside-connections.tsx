'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { cls, send } from './styles'
import { BusyDot } from './save'
import { State } from './state'
import type { ConnectionView } from '@/lib/company/connections'
import { IMAP_PROVIDERS, type ImapProvider } from '@/lib/company/connections-text'

// Settings → Connections: the Support inbox, GitHub and Stripe (Slice 6b-0). A key typed here goes
// to MarkOS's folder on this computer and is never shown again: each row reads "Connected" only.
// 7b-3 (D105): "AI Engineer: write access", one per product and repo, used only when you click
// Open pull request on a change. Its help line says exactly what to make.
// 7c-3 (D108): Plausible, a site and a Stats API key (and a self-hosted address), read for numbers only.

/** The write access's help line (D105): exactly what to make on GitHub. */
const WRITE_HELP = 'Make a fine-grained token on GitHub: Only select repositories → this one. Repository permissions: Contents: Read and write; Pull requests: Read and write.'

export function OutsideConnections({ rows, productId, productName }: { rows: ConnectionView[]; productId: string | null; productName: string | null }) {
  const router = useRouter()
  const [busy, setBusy] = useState<string | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  const [provider, setProvider] = useState<ImapProvider>('gmail')
  if (!productId) return <p className={cls.note}>Add a product first: connections belong to a product.</p>

  async function act(service: string, action: 'connect' | 'test' | 'disconnect', extra: Record<string, unknown> = {}) {
    setBusy(`${service}:${action}`)
    try {
      const out = await send(`/api/settings/connections/${service}`, 'POST', { action, productId, ...extra }) as { text?: string }
      toast.success(out.text ?? 'Done')
      if (action !== 'test') setOpen(null)
      router.refresh()
    } catch (err) {
      toast.error((err as Error).message)
    } finally {
      setBusy(null)
    }
  }

  const field = (form: HTMLFormElement, name: string) => (form.elements.namedItem(name) as HTMLInputElement | null)?.value ?? ''

  return (
    <div className="space-y-1">
      <h3 className="font-medium text-mk-text">Inbox, GitHub, Stripe, Plausible and write access{productName ? <span className="text-sm text-mk-muted"> · {productName}</span> : null}</h3>
      <p className={cls.note}>MarkOS’s own code reads these, read-only, except the AI Engineer’s write access, which is used only when you click Open pull request. Keys stay on this computer, are never shown again and are never shown to the AI.</p>
      <ul className={cls.list}>
        {rows.map(r => (
          <li key={r.service} className="py-3">
            <div className={cls.row.replace('py-3', '')}>
              <span className="min-w-0 text-mk-text">{r.name}{r.connected && r.detail ? <span className="text-sm text-mk-muted"> · {r.detail}</span> : null}</span>
              <span className="flex flex-wrap items-center gap-2">
                <State on={r.connected}>{r.connected ? 'Connected' : 'Not connected'}</State>
                {r.connected ? (
                  <>
                    <button type="button" className={cls.secondary} disabled={busy !== null} onClick={() => act(r.service, 'test')}><BusyDot on={busy === `${r.service}:test`} />Test</button>
                    {!r.fromEnv && <button type="button" className={cls.secondary} disabled={busy !== null} onClick={() => act(r.service, 'disconnect')}><BusyDot on={busy === `${r.service}:disconnect`} />Disconnect</button>}
                  </>
                ) : (
                  <button type="button" className={cls.secondary} onClick={() => setOpen(open === r.service ? null : r.service)}>Connect</button>
                )}
              </span>
            </div>
            {r.envProblem && <p className={cls.note} role="alert">{r.envProblem}</p>}
            {open === r.service && !r.connected && (
              <form className="mt-3 space-y-3" autoComplete="off" onSubmit={e => {
                e.preventDefault()
                const f = e.currentTarget
                if (r.service === 'imap') void act('imap', 'connect', { provider, address: field(f, 'address'), host: field(f, 'host'), password: field(f, 'password') })
                if (r.service === 'github') void act('github', 'connect', { repo: field(f, 'repo'), token: field(f, 'token') })
                if (r.service === 'stripe') void act('stripe', 'connect', { key: field(f, 'key') })
                if (r.service === 'github_write') void act('github_write', 'connect', { repo: field(f, 'repo'), token: field(f, 'token') })
                if (r.service === 'plausible') void act('plausible', 'connect', { site: field(f, 'site'), key: field(f, 'key'), host: field(f, 'host') })
              }}>
                {r.service === 'imap' && (
                  <>
                    <label className={cls.label}>Provider
                      <select className={cls.input} value={provider} onChange={e => setProvider(e.target.value as ImapProvider)}>
                        {(Object.keys(IMAP_PROVIDERS) as ImapProvider[]).map(p => <option key={p} value={p}>{IMAP_PROVIDERS[p].name}</option>)}
                      </select>
                    </label>
                    <label className={cls.label}>Inbox address<input name="address" type="email" className={cls.input} required /></label>
                    {provider === 'other' && <label className={cls.label}>Mail server (IMAP)<input name="host" className={cls.input} placeholder="imap.example.com" required /></label>}
                    <label className={cls.label}>App password<input name="password" type="password" className={cls.input} required /></label>
                    <p className={cls.note}>{IMAP_PROVIDERS[provider].help} Microsoft mailboxes need a sign-in MarkOS doesn’t support yet: forward support mail to a mailbox with app passwords, or paste emails.</p>
                  </>
                )}
                {r.service === 'github' && (
                  <>
                    <label className={cls.label}>Repo (owner/name)<input name="repo" className={cls.input} placeholder="Read from your product folder when empty" /></label>
                    <label className={cls.label}>Fine-grained token (optional for a public repo)<input name="token" type="password" className={cls.input} /></label>
                    <p className={cls.note}>Only fine-grained tokens with read access are accepted. Classic tokens can change your code, so they are refused.</p>
                  </>
                )}
                {r.service === 'github_write' && (
                  <>
                    <label className={cls.label}>Repo (owner/name)<input name="repo" className={cls.input} placeholder="Read from your product folder when empty" /></label>
                    <label className={cls.label}>Token (starts with github_pat_)<input name="token" type="password" className={cls.input} required /></label>
                    <p className={cls.note}>{WRITE_HELP}</p>
                    <p className={cls.note}>MarkOS uses it only when you click Open pull request on a change: it makes a proposed branch and a draft pull request, and never changes or merges another branch. Where your GitHub plan allows, protect your main branch too.</p>
                  </>
                )}
                {r.service === 'plausible' && (
                  <>
                    <label className={cls.label}>Site (as Plausible names it)<input name="site" className={cls.input} placeholder="example.com" required /></label>
                    <label className={cls.label}>Stats API key<input name="key" type="password" className={cls.input} /></label>
                    <label className={cls.label}>Your own Plausible’s address (only if you run it yourself)<input name="host" className={cls.input} placeholder="Empty for plausible.io" /></label>
                    <p className={cls.note}>Make a Stats API key in Plausible: Account settings, API keys. MarkOS reads visitors, visits, pageviews, bounce rate and visit duration for 7 and 30 days. The team sees these numbers only; the top sources are shown to you alone. An address you type must be https, with no port.</p>
                  </>
                )}
                {r.service === 'stripe' && (
                  <>
                    <label className={cls.label}>Restricted key<input name="key" type="password" className={cls.input} required /></label>
                    <p className={cls.note}>Make a restricted key with read access to Subscriptions and Prices. Secret keys can move money, so they are refused. A test-mode key’s numbers read “test data”.</p>
                  </>
                )}
                <button type="submit" className={cls.primary} disabled={busy !== null}><BusyDot on={busy === `${r.service}:connect`} />Connect</button>
              </form>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}
