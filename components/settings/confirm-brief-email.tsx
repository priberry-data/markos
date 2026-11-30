'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { BusyDot } from './save'
import { cls, send } from './styles'

// Reads the token from the address bar (after `#`, never sent to a server), clears it from
// the address bar, and posts it only when you press Confirm.

type Stage = 'reading' | 'missing' | 'ready' | 'busy' | 'done' | 'refused'

export function ConfirmBriefEmail() {
  const [{ stage, token }, setState] = useState<{ stage: Stage; token: string | null }>({ stage: 'reading', token: null })
  const [message, setMessage] = useState('')
  const [address, setAddress] = useState('')
  const setStage = (s: Stage) => setState(prev => ({ ...prev, stage: s }))

  const read = useRef(false)

  useEffect(() => {
    // Once per page: a development re-run would otherwise find the address bar already cleared.
    if (read.current) return
    read.current = true
    const t = new URLSearchParams(window.location.hash.slice(1)).get('t')
    // Keep the token out of the history and out of anything copied from the address bar.
    window.history.replaceState(null, '', window.location.pathname)
    setState({ stage: t ? 'ready' : 'missing', token: t })
  }, [])

  async function confirm() {
    if (!token) return
    setStage('busy')
    try {
      const out = await send('/api/brief-email', 'POST', { action: 'confirm', token }) as { address?: string }
      setAddress(typeof out.address === 'string' ? out.address : '')
      setStage('done')
    } catch (err) {
      setMessage((err as Error).message)
      setStage('refused')
    }
  }

  return (
    <section aria-labelledby="confirm-heading" className={cls.section}>
      <h1 id="confirm-heading" className="text-xl font-semibold text-mk-text">Morning brief by email</h1>
      {stage === 'reading' && <p className="text-mk-body">Reading the link…</p>}
      {stage === 'missing' && (
        <p className="text-mk-body">This link isn’t complete. Open it again from the email, on the computer running MarkOS.</p>
      )}
      {(stage === 'ready' || stage === 'busy') && (
        <>
          {/* This page reads nothing before your click (a GET writes and reads nothing), so the address
              is named after Confirm, from the answer. */}
          <p className="text-mk-text">Send MarkOS’s morning brief to the address this email came to?</p>
          <p className="text-mk-body">After each scheduled night, MarkOS will email you the headline, up to 3 decisions and how many drafts wait. Its text goes through Resend. You can turn it off in Settings.</p>
          <button type="button" onClick={confirm} disabled={stage === 'busy'} className={cls.primary}>
            <BusyDot on={stage === 'busy'} />Confirm
          </button>
        </>
      )}
      {stage === 'done' && (
        <p className="text-mk-text" role="status">Done. The morning brief will come to {address ? <span className="font-medium [overflow-wrap:anywhere]">{address}</span> : 'this address'} after each scheduled night.</p>
      )}
      {stage === 'refused' && <p className="text-mk-text" role="alert">{message}</p>}
      <p><Link href="/settings#connections" className={cls.link}>Open Settings</Link></p>
    </section>
  )
}
