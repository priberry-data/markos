// Settings in one place (Slice 2 step 4): the sections in the design's order, Advanced folded
// away, every control labelled, plain words, the look, where backups go on each system, and the
// product pages that hand off to each other without a loop.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { join, resolve } from 'node:path'
import { SettingsScreen } from '@/components/settings/settings-screen'
import { backupPlace, type SettingsView } from '@/lib/ui/settings-view'
import { nightShiftWords, SCHEDULE_COMMAND, SETTINGS_SECTIONS, settingsHref } from '@/lib/ui/settings'
import { redirectFor, VIEWS } from '@/lib/ui/route-map'
import { pageFileFor, repo } from './pages'
import { problems, textOf } from './plain-words'
import { lookProblems } from './look-rules'
import { read } from './source'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, refresh: () => {}, replace: () => {}, back: () => {}, prefetch: () => {} }),
  usePathname: () => '/settings',
  useSearchParams: () => new URLSearchParams(),
  redirect: () => { throw new Error('redirect') },
  notFound: () => { throw new Error('NEXT_NOT_FOUND') },
}))

const VIEW: SettingsView = {
  ai: {
    team: 'claude-code:sonnet', teamLabel: 'Claude Code (your Claude plan)', teamReady: true, searchVia: 'Claude Code', fallbackSearch: 'Claude Code',
    claudeCode: true, gemini: false, anthropic: false, compat: null, ollama: null, geminiModels: [], anthropicModels: [],
  },
  night: { words: nightShiftWords({ hour: 2, how: 'launchd' }), running: false, attempts: 40, hours: 5, unpriced: [] },
  connections: {
    social: [
      { id: 'twitter', name: 'X', connectHref: '/api/auth/twitter', username: 'acme', connected: true },
      { id: 'linkedin', name: 'LinkedIn', connectHref: '/api/auth/linkedin', username: null, connected: false },
    ],
    data: [{ name: 'Acme', envVar: 'DATA_URL_ACME', connected: false }],
    email: { ready: false, missing: 'key' },
  },
  morningEmail: { address: null, on: false, waiting: false, resendReady: false, keepLocal: false, paused: false, last: null },
  spend: { runBudgetUsd: 1, nightBudgetUsd: 20 },
  hold: { kind: 'none', until: null, since: null, held: 0 },
  backups: { folder: '/Users/me/Library/Mobile Documents/com~apple~CloudDocs/MarkOS Backups', where: 'icloud' },
  privacy: { reader: { firecrawl: false, jina: false }, mac: true },
  products: { count: 1, active: { id: 'p1', name: 'Acme', url: 'https://acme.example', intakeStatus: 'confirmed' } },
  calendar: { file: '/Users/me/Library/Application Support/MarkOS/calendar/markos.ics', dates: 3, typed: [{ id: '00000000-0000-4000-8000-000000000001', title: 'Venue visit', startsAt: '2027-01-05T14:30:00.000Z', minutes: 45 }] },
  advanced: {
    seats: [{ key: 'research', name: 'Research', title: 'Market research', current: 'claude-code:sonnet' }, { key: 'copy', name: 'Copy', title: 'Writes posts', current: 'claude-code:sonnet' }],
    models: [{ value: 'claude-code:sonnet', label: 'Sonnet (Claude Code)' }, { value: 'claude-code:opus', label: 'Opus (Claude Code)' }],
    rulesFor: { id: 'p1', name: 'Acme' },
    rules: [{ id: 'r1', rule: 'Never mention pricing', origin: 'manual' }],
    you: { name: 'Sam', role: 'Founder', company: 'Acme', replyTo: 'sam@acme.example' },
  },
}

const render = (over: Partial<SettingsView> = {}) => renderToStaticMarkup(createElement(SettingsScreen, { view: { ...VIEW, ...over }, tz: 'UTC' }))

describe('Settings sections', () => {
  it('are the design’s, in its order', () => {
    expect(SETTINGS_SECTIONS.map(s => s.label)).toEqual([
      'Your AI', 'Night shift', 'Repeats', 'Connections', 'Calendar', 'AI Engineer', 'Spend and caps', 'Away and Pause', 'Backups', 'Privacy', 'Your product', 'Advanced',
    ])
  })

  it('AI Engineer shows only while it is on the team (7b-3): the opt-in, off unless ticked, and its copies with their size; no merge button', () => {
    const none = render()
    expect(none).not.toContain('<section id="ai-engineer"')
    expect(none).not.toContain('href="#ai-engineer"')
    const html = render({ engineer: { saysAi: false, copies: [{ folder: '/tmp/engineer/work/abc-123456', size: '340 MB', state: 'opened', words: 'fix the total' }] } })
    expect(html).toContain('<section id="ai-engineer"')
    expect(html).toContain('href="#ai-engineer"')
    expect(html).toContain('Say in each pull request that an AI prepared it')
    expect(html).toMatch(/>Off</)
    expect(html).toContain('340 MB')
    expect(html).toContain('/tmp/engineer/work/abc-123456')
    expect(html).not.toMatch(/>\s*Merge/i)
  })

  it('Calendar (7c-1, D106) shows the combined file’s path, a download of it, no feed, and Remove on each event you made', () => {
    const html = render()
    expect(html).toContain('<section id="calendar"')
    expect(html).toContain('href="#calendar"')
    expect(html).toContain('/Users/me/Library/Application Support/MarkOS/calendar/markos.ics')
    expect(html).toContain('Import it into the calendar app you use.')
    // Fix round 1 (review F4): about the file, not the computer: events you type are in backups too.
    expect(html).toContain('There’s no feed: MarkOS sends the file nowhere, so import it again to bring in new dates.')
    expect(html).not.toContain('nothing leaves')
    // Fix round 1 (review F11): a button that saves the file or says why not, never a plain download link.
    expect(html).toContain('Download the calendar file')
    expect(html).toContain('data-add-calendar')
    expect(html).toContain('3 dates in it now.')
    expect(html).toContain('Venue visit')
    expect(html).toMatch(/>Remove</)
    expect(render({ calendar: undefined })).not.toContain('<section id="calendar"')
  })

  it('Repeats shows only once a repeat exists (week-one rule, Slice 4a-5)', () => {
    const none = render()
    expect(none).not.toContain('<section id="repeats"')
    expect(none).not.toContain('href="#repeats"')
    const html = renderToStaticMarkup(createElement(SettingsScreen, { view: { ...VIEW, repeats: [
      { id: 'r1', name: 'Check this week’s sign-ups', words: 'Every Monday', last: null, next: '2026-12-14T02:00:00.000Z', paused: false, held: false },
      { id: 'r2', name: 'Monthly numbers', words: 'Every month on the 1st', last: '2026-12-01T02:00:00.000Z', next: null, paused: false, held: true },
    ] }, tz: 'UTC' }))
    expect(html).toContain('<section id="repeats"')
    expect(html).toContain('href="#repeats"')
    expect(html).toContain('Every Monday · hasn’t run yet · next Mon 14 Dec')
    expect(html).toContain('Restored from a backup')
    expect(html).toMatch(/>Resume</)
  })

  it('render in that order, each with a heading, and the list at the top links to every one', () => {
    const html = render()
    const shown = SETTINGS_SECTIONS.filter(s => s.id !== 'repeats' && s.id !== 'ai-engineer')
    const at = shown.map(s => html.indexOf(`<section id="${s.id}"`))
    expect(at.every(i => i > 0)).toBe(true)
    expect([...at].sort((a, b) => a - b)).toEqual(at)
    for (const s of shown) {
      expect(html).toContain(`href="#${s.id}"`)
      expect(html).toMatch(new RegExp(`<h2 id="${s.id}-heading"[^>]*>${s.label}</h2>`))
    }
    expect(settingsHref('connections')).toBe('/settings#connections')
    expect(redirectFor('/settings')).toBeNull()
  })

  it('folds Advanced away: models, house rules, you and appearance sit inside <details>', () => {
    const html = render()
    const open = html.indexOf('<details', html.indexOf('<section id="advanced"'))
    const close = html.indexOf('</details>', open)
    expect(open).toBeGreaterThan(0)
    for (const t of ['A model per seat', 'House rules for Acme', '>You<', 'Appearance', 'Match this computer']) {
      const i = html.indexOf(t)
      expect(i, t).toBeGreaterThan(open)
      expect(i, t).toBeLessThan(close)
    }
    // Nothing from Advanced shows before it.
    expect(html.slice(0, open)).not.toContain('A model per seat')
    // Fix round 1 (review F7): the note says what the 7c rows follow.
    expect(html).toContain('Each seat follows your team’s AI unless you pick one here, and a seat or role you pick one for keeps your choice. A role you added otherwise follows the seat it works under, and the AI Engineer runs on Claude Code.')
  })

  it('labels every control and names every button', () => {
    const html = render()
    const unlabelled: string[] = []
    for (const m of html.matchAll(/<(input|select|textarea)\b[^>]*>/g)) {
      const tag = m[0]
      if (/type="hidden"/.test(tag) || /aria-label="[^"]+"/.test(tag)) continue
      const id = tag.match(/\bid="([^"]+)"/)?.[1]
      if (id && html.includes(`for="${id}"`)) continue
      const before = html.slice(0, m.index)
      if (before.lastIndexOf('<label') > before.lastIndexOf('</label>')) continue
      unlabelled.push(tag)
    }
    expect(unlabelled).toEqual([])
    expect([...html.matchAll(/<(input|select|textarea)\b/g)].length).toBeGreaterThan(12)
    const nameless = [...html.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)]
      .filter(b => !/aria-label="[^"]+"/.test(b[1]) && !b[2].replace(/<[^>]+>/g, '').trim()).map(b => b[0])
    expect(nameless).toEqual([])
  })

  it('uses plain words and the look, including inside shared pieces', () => {
    const html = render()
    expect(textOf(html).flatMap(problems)).toEqual([])
    const classes = [...html.matchAll(/class="([^"]*)"/g)].map(m => m[1]).join(' ')
    expect(lookProblems(classes)).toEqual([])
  })
})

describe('what each section says', () => {
  it('the night shift: on, its hour, Run now, and the caps', () => {
    const html = render()
    expect(html).toContain('starts at 02:00 every night')
    expect(html).toContain('Run now')
    expect(html).toContain('40 AI calls')
    expect(html).not.toContain(SCHEDULE_COMMAND)
  })

  it('the night shift when it isn’t scheduled shows how to schedule it, and cron says it misses nights', () => {
    const html = render({ night: { ...VIEW.night, words: nightShiftWords(null) } })
    expect(html).toContain(SCHEDULE_COMMAND)
    expect(html).toContain('Not scheduled yet')
    expect(nightShiftWords({ hour: 3, how: 'cron' })).toMatchObject({ on: true, note: expect.stringContaining('misses a night') })
    expect(nightShiftWords({ hour: 3, how: 'systemd' }).note).toBeNull()
  })

  it('backups: where they go, and that they wait for a scheduled night', () => {
    expect(render()).toContain('After each scheduled night shift, MarkOS backs up your data to this folder in iCloud Drive')
    const off = render({ night: { ...VIEW.night, words: nightShiftWords(null) }, backups: { folder: '/home/sam/.local/share/markos/backups', where: 'here' }, privacy: { ...VIEW.privacy, mac: false } })
    expect(off).toContain('nothing is backed up by itself')
    expect(off).toContain('node scripts/markos.mjs backup')
    expect(off).not.toContain('iCloud')
  })

  it('a price MarkOS doesn’t know gets no dollar cap, and says so', () => {
    expect(render({ night: { ...VIEW.night, unpriced: ['qwen3 (Ollama)'] } })).toContain('No dollar cap for qwen3 (Ollama)')
  })

  it('connections: a connected account, one to connect, and why email is off', () => {
    const html = render()
    expect(html).toContain('acme')
    expect(html).toContain('href="/api/auth/linkedin"')
    expect(html).toContain('Not set up, so sending is off')
    expect(render({ connections: { ...VIEW.connections, email: { ready: false, missing: 'from' } } })).toContain('Needs RESEND_FROM_EMAIL')
    expect(render({ connections: { ...VIEW.connections, email: { ready: true, missing: null } } })).toContain('Ready to send')
  })

  it('Away and Pause: plain explanations, the state now, and the controls', () => {
    expect(render()).toContain('Neither is on.')
    expect(render({ hold: { kind: 'paused', until: null, since: '2026-11-30T09:00:00Z', held: 0 } })).toContain('Paused now.')
    expect(render({ hold: { kind: 'away', until: '2026-12-04T23:59:59Z', since: null, held: 2 } })).toContain('Away until 4 Dec.')
    expect(render()).toContain('data-surface="stop-controls"')
  })

  it('your product: with one, its details, goals and adding a second; with more, the product list', () => {
    const one = render()
    expect(one).toContain(`href="${VIEWS.settingsProduct}"`)
    expect(one).toContain(`href="${VIEWS.goals}"`)
    expect(one).toContain('Add a second product')
    const two = render({ products: { count: 2, active: VIEW.products.active } })
    expect(two).toContain(`href="${VIEWS.products}"`)
    expect(two).not.toContain('Add a second product')
  })

  it('house rules only show when there is a product to hold them', () => {
    expect(render({ advanced: { ...VIEW.advanced, rulesFor: null } })).not.toContain('House rules for')
  })
})

describe('where backups go', () => {
  const home = '/home/sam'
  it('the folder you set wins on every system', () => {
    for (const os of ['darwin', 'linux', 'win32']) {
      expect(backupPlace({ MARKOS_BACKUP_DIR: '/backups' }, os, home, () => true)).toEqual({ folder: '/backups', where: 'custom' })
    }
  })
  it('iCloud Drive on a Mac that has it, but never for a second install', () => {
    expect(backupPlace({}, 'darwin', home, () => true)).toEqual({ folder: join(home, 'Library', 'Mobile Documents', 'com~apple~CloudDocs', 'MarkOS Backups'), where: 'icloud' })
    expect(backupPlace({}, 'darwin', home, () => false).where).toBe('here')
    expect(backupPlace({ MARKOS_HOME: '/tmp/markos-test' }, 'darwin', home, () => true)).toEqual({ folder: join(resolve('/tmp/markos-test'), 'backups'), where: 'here' })
  })
  it('the MarkOS folder on Linux and Windows', () => {
    expect(backupPlace({}, 'linux', home, () => true)).toEqual({ folder: join(home, '.local', 'share', 'markos', 'backups'), where: 'here' })
    expect(backupPlace({ LOCALAPPDATA: 'C:/Users/sam/AppData/Local' }, 'win32', home, () => true)).toEqual({ folder: join('C:/Users/sam/AppData/Local', 'MarkOS', 'backups'), where: 'here' })
  })
  it('matches what scripts/markos.mjs does (scripts/paths.mjs backupDirFor; tests/utils/backup-dir.test.ts)', () => {
    const src = read(join(repo, 'scripts/markos.mjs'))
    expect(src).toContain('backupDirFor({ support: SUPPORT, policy: await readAiPolicy(SUPPORT)')
    const paths = read(join(repo, 'scripts/paths.mjs'))
    expect(paths).toContain("if (env.MARKOS_BACKUP_DIR) return { folder: env.MARKOS_BACKUP_DIR, where: 'custom' }")
    expect(paths).toContain("'MarkOS Backups'")
    expect(paths).toContain("p.join(support, 'backups')")
  })
})

describe('the product pages', () => {
  it('exist where Settings links', () => {
    for (const p of [VIEWS.settings, VIEWS.settingsProduct, VIEWS.goals, VIEWS.products, VIEWS.newProduct]) {
      expect(pageFileFor(p), p).not.toBeNull()
      expect(redirectFor(p), p).toBeNull()
    }
  })

  it('hand off without a loop: one product goes to Settings, more than one goes to Products', () => {
    const list = read(join(repo, 'app/(dashboard)/products/page.tsx'))
    const mine = read(join(repo, 'app/(dashboard)/settings/product/page.tsx'))
    expect(list).toMatch(/products\.length === 1\) redirect\(hrefFor\('settingsProduct'\)\)/)
    expect(mine).toMatch(/active\.length > 1\) redirect\(hrefFor\('products'\)\)/)
  })
})
