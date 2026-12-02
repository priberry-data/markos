import { NextResponse } from 'next/server'
import { SetupError, runLaunchNow, workWhileISleep, type Where } from '@/lib/company/onboarding'

// Screen 3 of onboarding (Slice 5b-3): the founder's clicks. "start" is Work while I sleep;
// "run-now" starts the launch on a model on this computer. Nothing here schedules, posts or sends.
export async function POST(req: Request) {
  const body = await req.json().catch(() => ({})) as { action?: unknown; productId?: unknown; goal?: unknown }
  const productId = typeof body.productId === 'string' ? body.productId : ''
  if (!/^[0-9a-f-]{36}$/i.test(productId)) return NextResponse.json({ error: 'Which product?' }, { status: 400 })
  try {
    const [{ startLaunch }, { runChecks }] = await Promise.all([import('@/lib/engine/orchestrator'), import('@/lib/engine/execs/qa')])
    if (body.action === 'run-now') return NextResponse.json({ outcome: await runLaunchNow(productId, startLaunch) })
    if (body.action !== 'start') return NextResponse.json({ error: 'Unknown action' }, { status: 400 })
    const [{ applyModelSettings }, { teamDefault }, { whereItRuns }, { testOf }] = await Promise.all([
      import('@/lib/engine/execs/context'), import('@/lib/llm/models'), import('@/lib/company/local'), import('@/lib/company/ai-test'),
    ])
    await applyModelSettings()
    const team = teamDefault()
    const test = team ? testOf(team) : null
    const result = await workWhileISleep(productId, typeof body.goal === 'string' ? body.goal : '', {
      where: whereItRuns(team) as Where,
      testSecondsPerCall: test?.ok ? test.seconds : null,
      runChecks, startLaunch,
    })
    return NextResponse.json(result)
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: err instanceof SetupError ? 409 : 500 })
  }
}
