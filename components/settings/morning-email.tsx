'use client'

import { useId, useState } from 'react'
import type { MorningEmailView } from '@/lib/company/brief-email'
import { State } from './state'
import { cls, send } from './styles'
import { BusyDot, useSave } from './save'

// The morning brief by email, under Connections. Off until you confirm your own address from a
// link that only works on this computer. Every button here is a click the local guard checks.

function lastWords(last: MorningEmailView['last']): string | null {
  if (!last) return null
  const when = new Date(last.at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
  if (last.status === 'sent') return `Last sent ${when}.`
  if (last.status === 'skipped') return `Not sent after the night of ${when}: ${last.error ?? 'it was off'}`
  if (last.status === 'failed') return `Couldn’t send after the night of ${when}: ${last.error ?? 'Resend refused it'}. It isn’t sent again for that night.`
  return null
}

export function MorningEmail({ m }: { m: MorningEmailView }) {
  const [address, setAddress] = useState(m.address ?? '')
  const { busy, run } = useSave()
  const id = useId()
  const blocked = !m.resendReady || m.keepLocal || m.paused
  const last = lastWords(m.last)

  return (
    <div id="morning-email" className="scroll-mt-24 space-y-3">
      <h3 className="font-medium text-mk-text">Morning brief by email</h3>
      <p className={cls.note}>
        After each scheduled night, MarkOS can email the morning brief to your own address: the headline, up to 3 decisions, how many drafts wait, and whether the night finished.
        Its text goes through Resend. Nothing comes after Run now, nothing while Paused, and under Away it comes marked “while you’re away”.
      </p>

      <div className={cls.row}>
        <span className="min-w-0 text-mk-text">
          {m.on ? <>Sent to <span className="break-all">{m.address}</span></> : m.waiting ? <>Confirm email sent to <span className="break-all">{m.address}</span></> : 'Your address'}
        </span>
        <State on={m.on}>{m.on ? 'On' : m.waiting ? 'Waiting for your Confirm' : 'Off'}</State>
      </div>

      {!m.resendReady && <p className="text-mk-body">Set up Resend first (Email, above): it sends this email.</p>}
      {m.keepLocal && <p className="text-mk-body">Off while everything stays on this computer.</p>}
      {m.paused && <p className="text-mk-body">Paused: nothing is sent until you press Resume.</p>}
      {m.waiting && (
        <p className="text-mk-body">Open the link in that email on this computer and press Confirm. It works once, for 24 hours.</p>
      )}

      {!m.on && (
        <form className="space-y-3" onSubmit={e => {
          e.preventDefault()
          run('start', () => send('/api/brief-email', 'POST', { action: 'start', address: address.trim() }), 'Confirm email sent. Open it on this computer.')
        }}>
          <div>
            <label htmlFor={`${id}-address`} className={cls.label}>Your email address</label>
            <input
              id={`${id}-address`} type="email" autoComplete="email" maxLength={254} className={cls.input}
              value={address} onChange={e => setAddress(e.target.value)} disabled={blocked} aria-describedby={`${id}-address-hint`}
            />
            <span id={`${id}-address-hint`} className={cls.hint}>One address, your own. The link only works on this computer. At most 3 confirm emails a day.</span>
          </div>
          <button type="submit" className={cls.primary} disabled={blocked || busy !== null || !address.trim()}>
            <BusyDot on={busy === 'start'} />Send a confirm email
          </button>
        </form>
      )}

      {(m.on || m.address) && (
        <div className="flex flex-wrap gap-3">
          {m.on && (
            <button type="button" className={cls.secondary} disabled={busy !== null} onClick={() => run('off', () => send('/api/brief-email', 'POST', { action: 'off' }), 'Morning email turned off')}>
              <BusyDot on={busy === 'off'} />Turn off
            </button>
          )}
          <button type="button" className={cls.secondary} disabled={busy !== null} onClick={() => run('forget', async () => { await send('/api/brief-email', 'POST', { action: 'forget' }); setAddress('') }, 'Address forgotten')}>
            <BusyDot on={busy === 'forget'} />Forget this address
          </button>
        </div>
      )}

      {last && <p className={cls.note}>{last}</p>}
    </div>
  )
}
