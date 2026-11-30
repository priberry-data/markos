import type { Metadata } from 'next'
import { ConfirmBriefEmail } from '@/components/settings/confirm-brief-email'

// The page a confirm link opens: http://localhost:<port>/brief-email/confirm#t=<token>.
// It writes nothing and reads nothing: a GET (a mail app opening links ahead of you, a link
// scanner) confirms nothing. The token stays after `#`, which a browser never sends; the
// Confirm click posts it with this window's nonce. No referrer leaves this page (proxy.ts also
// sends Referrer-Policy: no-referrer).
export const metadata: Metadata = {
  title: 'Confirm your address · MarkOS',
  referrer: 'no-referrer',
  robots: { index: false, follow: false },
}

export default function ConfirmBriefEmailPage() {
  return (
    <main className="mx-auto max-w-xl px-4 py-16">
      <ConfirmBriefEmail />
    </main>
  )
}
