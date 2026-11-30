// The week-one surface (design §9): every region a fresh install may show, marked in the
// page with data-surface="…". tests/ui/week-one.test.ts renders Today from a fresh-install
// view and scripts/check-pages.mjs reads the real page on CI; both fail on anything else.
export const WEEK_ONE = ['nav', 'ask-bar', 'status-line', 'needs-you', 'review-row', 'overnight', 'your-asks', 'stop-controls', 'team-working', 'team-more'] as const

export type Surface = (typeof WEEK_ONE)[number]

/** Today's regions that must always render, even with nothing in them. */
export const TODAY_REQUIRED: readonly Surface[] = ['status-line', 'needs-you', 'overnight', 'your-asks']

/** The data-surface values in a page's HTML. */
export function surfacesIn(html: string): string[] {
  return [...new Set([...html.matchAll(/data-surface="([^"]+)"/g)].map(m => m[1]))]
}
