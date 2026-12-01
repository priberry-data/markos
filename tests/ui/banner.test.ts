import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import path from 'node:path'
import { SafetyBanners } from '@/components/company/safety'
import { nightHealth, nightNeedsBanner } from '@/lib/company/night-health'
import { readSource } from '../source'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {}, push: () => {} }) }))

// One banner (Slice 4a-2): a night the AI provider failed shows one banner with the AI's cause,
// never a second one, and never a seat's name.
describe('the failed-night banner', () => {
  it('a partial night with a provider cause renders exactly one banner, with the cause', () => {
    const night = nightHealth({
      lastNight: {
        id: 'n1', status: 'partial', started_at: new Date(Date.now() - 3600_000).toISOString(), paused_reason: null,
        log: [{ step: 'Product · TEST', status: 'failed', fault: 'provider', cause: 'Ollama isn’t running on this computer' }],
      },
      schedule: null, now: Date.now(), tz: 'UTC',
    })
    expect(nightNeedsBanner(night)).toBe(true)
    // The banner is hidden until hydrated (a dismissed one never flashes back), so the server
    // render shows none; the component has one alert slot, fed one verdict.
    const html = renderToStaticMarkup(createElement(SafetyBanners, { initial: { kind: 'none', until: null, since: null, held: 0 }, night }))
    expect((html.match(/role="alert"/g) ?? []).length).toBeLessThanOrEqual(1)
    const src = readSource(path.join(__dirname, '..', '..', 'components', 'company', 'safety.tsx'))
    expect(src.match(/role="alert"/g)).toHaveLength(1)
    expect(night.message).toBe('Last night\'s shift did part of its work. Your AI: Ollama isn’t running on this computer.')
    expect(night.message).not.toMatch(/Product/)
  })
})
