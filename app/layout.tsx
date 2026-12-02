import type { Metadata } from 'next'
import './globals.css'
import { Toaster } from '@/components/ui/sonner'
import { ThemeProvider } from '@/components/theme'
import { NonceFetch } from '@/components/nonce-fetch'

// The computer's own typeface (SF on a Mac, Segoe on Windows, the desktop's sans on Linux): building
// MarkOS needs no network and the app never calls a font host.
export const metadata: Metadata = {
  title: 'MarkOS',
  description: 'Your executive team, on your computer.',
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className="h-full" suppressHydrationWarning>
      <body className="min-h-full bg-mk-bg text-mk-text antialiased">
        <NonceFetch />
        <ThemeProvider>
          {children}
          <Toaster position="top-right" />
        </ThemeProvider>
      </body>
    </html>
  )
}
