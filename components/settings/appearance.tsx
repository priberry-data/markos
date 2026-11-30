'use client'

import { useSyncExternalStore } from 'react'
import { useTheme } from 'next-themes'

const CHOICES = [
  { value: 'system', label: 'Match this computer' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
] as const

// Light, dark or the computer's own setting. Remembered in this browser (components/theme.tsx).
export function Appearance() {
  const { theme, setTheme } = useTheme()
  // False on the server and in the first render, so nothing is checked before the saved choice is known.
  const mounted = useSyncExternalStore(() => () => {}, () => true, () => false)
  const current = mounted ? (theme ?? 'system') : null
  return (
    <fieldset className="space-y-2">
      <legend className="mb-1 text-sm font-medium text-mk-text">How MarkOS looks</legend>
      <div className="flex flex-wrap gap-2">
        {CHOICES.map(c => (
          <label key={c.value}
            className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-mk-line px-3 py-2 text-sm text-mk-text has-[:checked]:border-mk-accent has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-mk-accent">
            <input type="radio" name="appearance" value={c.value} checked={current === c.value} onChange={() => setTheme(c.value)}
              className="accent-mk-accent" />
            {c.label}
          </label>
        ))}
      </div>
    </fieldset>
  )
}
