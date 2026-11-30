'use client'

import { useEffect } from 'react'
import { ASK_BAR_ID, shouldFocusAskBar } from '@/lib/ui/keys'

/** "/" focuses the Ask bar from anywhere, unless you're already typing somewhere. */
export function Keys() {
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const el = e.target instanceof HTMLElement ? e.target : null
      const ok = shouldFocusAskBar({
        key: e.key, metaKey: e.metaKey, ctrlKey: e.ctrlKey, altKey: e.altKey, shiftKey: e.shiftKey, isComposing: e.isComposing,
        defaultPrevented: e.defaultPrevented, tagName: el?.tagName ?? null, isContentEditable: el?.isContentEditable ?? false,
      })
      if (!ok) return
      const box = document.getElementById(ASK_BAR_ID)
      if (!box) return
      e.preventDefault()
      box.focus()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])
  return null
}
