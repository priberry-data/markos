'use client'

import { useSyncExternalStore } from 'react'
import { ThemeProvider as NextThemes, useTheme } from 'next-themes'
import { Moon, Sun } from 'lucide-react'

// Follows the computer's light or dark setting; a choice made here wins and is remembered
// on this computer, applied before the first paint so there's no flash.
export function ThemeProvider({ children }: { children: React.ReactNode }) {
  return (
    <NextThemes attribute={['data-theme', 'class']} defaultTheme="system" enableSystem storageKey="markos-theme" disableTransitionOnChange>
      {children}
    </NextThemes>
  )
}

export function ThemeToggle() {
  const { resolvedTheme, setTheme } = useTheme()
  // False during server rendering, true in the browser: no theme guess before hydration.
  const mounted = useSyncExternalStore(() => () => {}, () => true, () => false)
  const dark = mounted && resolvedTheme === 'dark'
  return (
    <button onClick={() => setTheme(dark ? 'light' : 'dark')} aria-label={dark ? 'Switch to light mode' : 'Switch to dark mode'}
      title={dark ? 'Light mode' : 'Dark mode'}
      className="p-2 rounded-lg text-mk-muted hover:text-mk-text hover:bg-mk-line transition-colors focus-visible:outline-2 focus-visible:outline-mk-accent">
      {dark ? <Sun className="w-4 h-4" aria-hidden="true" /> : <Moon className="w-4 h-4" aria-hidden="true" />}
    </button>
  )
}
