// Shared looks for Settings, in a plain module so server and client components can both use
// them. Text is at least 12px, never uppercase, and at least 4.5:1 against its background
// (tests/ui/contrast.test.ts, tests/ui/look.test.ts). Fields and secondary buttons are edged in
// mk-control-line, 3:1 or more against the card (WCAG 1.4.11).

const focus = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-mk-accent'

export const cls = {
  section: 'scroll-mt-24 space-y-4 rounded-2xl border border-mk-line bg-mk-card p-5 sm:p-6',
  h2: 'text-lg font-semibold text-mk-text',
  lead: 'text-mk-body',
  note: 'text-sm text-mk-muted',
  label: 'mb-1.5 block text-sm font-medium text-mk-text',
  hint: 'mt-1 block text-sm text-mk-muted',
  input: 'w-full rounded-lg border border-mk-control-line bg-mk-bg px-3 py-2 text-sm text-mk-text focus:border-mk-accent focus-visible:outline-2 focus-visible:outline-mk-accent',
  primary: `inline-flex items-center gap-2 rounded-lg bg-mk-accent px-4 py-2 text-sm font-medium text-white hover:bg-mk-accent-strong disabled:opacity-60 ${focus}`,
  secondary: `inline-flex items-center gap-2 rounded-lg border border-mk-control-line px-3 py-1.5 text-sm text-mk-text hover:bg-mk-bg disabled:opacity-60 ${focus}`,
  link: `rounded font-medium text-mk-accent-soft underline-offset-4 hover:underline ${focus}`,
  row: 'flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3',
  list: 'divide-y divide-mk-line',
  code: 'rounded bg-mk-bg px-1.5 py-0.5 font-mono text-sm text-mk-text',
}

/** PATCH/POST/DELETE to a local endpoint; throws the endpoint's own message. Browser only. */
export async function send(url: string, method: string, body?: unknown): Promise<unknown> {
  const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  const out = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error((out as { error?: string }).error ?? 'That didn’t work. Try again.')
  return out
}
