'use client'

import { useEffect } from 'react'
import { PING_MS, shouldPing } from '@/lib/ui/attention'
import { nowMs } from '@/lib/utils/clock'

/**
 * The attention meter (Slice 4b-6): every minute, while this page is visible and a key or pointer
 * event happened in the last minute, it tells MarkOS one more minute was spent here. A tab left
 * open in the background, or a screen nobody touches, counts nothing. Renders nothing.
 */
export function Attention() {
  useEffect(() => {
    let lastInput: number | null = null
    const touched = () => { lastInput = nowMs() }
    const events = ['keydown', 'pointerdown', 'pointermove', 'wheel', 'touchstart'] as const
    for (const e of events) window.addEventListener(e, touched, { passive: true })
    const timer = window.setInterval(() => {
      if (!shouldPing({ visible: document.visibilityState === 'visible', lastInputMs: lastInput, nowMs: nowMs() })) return
      fetch('/api/presence/minute', { method: 'POST' }).catch(() => {})
    }, PING_MS)
    return () => {
      window.clearInterval(timer)
      for (const e of events) window.removeEventListener(e, touched)
    }
  }, [])
  return null
}
