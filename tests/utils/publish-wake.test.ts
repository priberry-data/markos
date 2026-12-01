import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { nextMidnight, publishWake, readNextPost, shouldStart, TICK_MS, WINDOW_MS } from '../../scripts/publish-wake.mjs'
import { adoptServer } from '../../scripts/adopt.mjs'

// The hourly post check (Slice 4b-3, F6; review 4b round 2, must-fix 1): it starts MarkOS only
// when a post is due within the hour and sends aren't held, then owns the whole job, since the
// schedules never start a second check while one runs: it keeps the server up while any approved
// post is due within 65 minutes of now and before midnight, and stops only a server it started.
// A stub server stands in for the child process: it "ticks" every 5 minutes from 30 s after start
// and posts what is due. Local time throughout: the check's hours are the computer's.
const at = (h: number, m = 0) => new Date(2026, 11, 1, h, m).getTime()
const NOW = at(10)
const MIN = 60_000
const iso = (ms: number) => new Date(ms).toISOString()

interface Opts {
  start?: number
  posts?: number[]
  /** Posts approved while the check runs: [when approved, when due]. */
  approve?: Array<[number, number]>
  held?: boolean
  file?: boolean
  running?: boolean
  /** When `markos.mjs open` attaches and turns the server into a normal one. */
  openedAt?: number
  /** When `markos.mjs stop` stops the server from elsewhere. */
  goneAt?: number
  /** Work running in the server until then (a night shift that attached). */
  busyUntil?: number
  /** A server whose claim never takes the post. */
  neverPosts?: boolean
}

function harness(o: Opts = {}) {
  const t0 = o.start ?? NOW
  let now = t0
  let startedAt: number | null = null
  let stopped = false
  let lastTick: number | null = null
  const posts = [...(o.posts ?? [])]
  const approve = [...(o.approve ?? [])]
  const posted: Array<{ due: number; at: number }> = []
  const calls: string[] = []
  const env: Record<string, string | undefined> = {}
  const files: Record<string, string> = {}
  const nextOf = () => posts.filter(p => !posted.some(x => x.due === p)).sort((a, b) => a - b)[0] ?? null
  const mins = () => Math.round((now - t0) / MIN)
  // Before the server runs, the file is as the last server left it (written an hour ago).
  if (o.file !== false) files['/s/next-post.json'] = JSON.stringify({ next_due_at: nextOf() === null ? null : iso(nextOf()!), held: !!o.held, at: iso(t0 - 3600_000) })
  const tick = () => {
    if (startedAt === null || stopped) return
    for (let t = (lastTick ?? startedAt + 30_000 - TICK_MS) + TICK_MS; t <= now; t += TICK_MS) {
      while (approve.length && approve[0][0] <= t) posts.push(approve.shift()![1])
      if (!o.neverPosts) for (const p of posts) if (p <= t && !posted.some(x => x.due === p)) posted.push({ due: p, at: t })
      lastTick = t
      const n = nextOf()
      files['/s/next-post.json'] = JSON.stringify({ next_due_at: n === null ? null : iso(n), held: false, at: iso(t) })
    }
  }
  const h = {
    file: '/s/next-post.json', env,
    now: () => now,
    exists: (f: string) => f in files,
    read: (f: string) => { if (!(f in files)) throw new Error('no file'); return files[f] },
    start: async () => { calls.push('start'); if (o.running) return false; startedAt = now; return true },
    stop: async () => { calls.push(`stop@${mins()}`); stopped = true },
    health: async () => {
      if (startedAt === null || stopped) return null
      if (o.goneAt !== undefined && now >= o.goneAt) return null
      return { running: o.busyUntil !== undefined && now < o.busyUntil ? 1 : 0, noWake: !(o.openedAt !== undefined && now >= o.openedAt) }
    },
    sleep: async (ms: number) => { now += ms; tick() },
    say: () => undefined,
  }
  const stopAt = () => Number(calls.find(c => c.startsWith('stop@'))?.split('@')[1] ?? NaN)
  return { h, calls, env, posted, stopAt, onTime: () => posted.every(p => p.at - p.due <= TICK_MS) }
}

describe('markos.mjs publish', () => {
  it('nothing due in the next 65 minutes: exits with no child process started', async () => {
    for (const posts of [[], [NOW + WINDOW_MS + MIN]]) {
      const { h, calls, env } = harness({ posts })
      expect(await publishWake(h)).toBe('skipped')
      expect(calls).toEqual([])
      expect(env.MARKOS_NO_WAKE).toBeUndefined()
    }
  })

  it('held (Pause or Away): exits, even with a post due', async () => {
    const { h, calls } = harness({ posts: [NOW], held: true })
    expect(await publishWake(h)).toBe('held')
    expect(calls).toEqual([])
  })

  it('before 07:00 (a missed check replayed when the computer wakes): nothing starts, the post waits for 07:00', async () => {
    const { h, calls } = harness({ start: at(3), posts: [at(2, 30)] })
    expect(await publishWake(h)).toBe('early')
    expect(calls).toEqual([])
  })

  it('a post due at 10:20: the 10:00 check keeps MarkOS up, it goes out by 10:25, then the check stops the server it started', async () => {
    const { h, calls, env, posted, stopAt, onTime } = harness({ posts: [NOW + 20 * MIN] })
    expect(await publishWake(h)).toBe('posted-check')
    expect(env.MARKOS_NO_WAKE).toBe('1')
    expect(posted).toHaveLength(1)
    expect(onTime()).toBe(true)
    expect(calls[0]).toBe('start')
    expect(stopAt()).toBeGreaterThanOrEqual(20)
    expect(stopAt()).toBeLessThanOrEqual(27)
  })

  it('two posts in one hour, at 10:10 and 10:50: both go out on time', async () => {
    const { h, posted, onTime } = harness({ posts: [NOW + 10 * MIN, NOW + 50 * MIN] })
    await publishWake(h)
    expect(posted).toHaveLength(2)
    expect(onTime()).toBe(true)
  })

  it('posts at 10:20 and 11:03: the one running check keeps the server up for both (no second check is started meanwhile)', async () => {
    for (const second of [at(11, 3), at(11, 20)]) {
      const { h, calls, posted, onTime, stopAt } = harness({ posts: [at(10, 20), second] })
      expect(await publishWake(h)).toBe('posted-check')
      expect(calls.filter(c => c === 'start')).toHaveLength(1)
      expect(posted).toHaveLength(2)
      expect(onTime()).toBe(true)
      expect(stopAt()).toBeLessThanOrEqual((second - NOW) / MIN + 7)
    }
  })

  it('a post approved while the check runs is seen at once (the check re-reads the schedule)', async () => {
    const { h, posted, onTime } = harness({ posts: [at(10, 10)], approve: [[at(10, 8), at(10, 40)]] })
    await publishWake(h)
    expect(posted.map(p => p.due)).toEqual([at(10, 10), at(10, 40)])
    expect(onTime()).toBe(true)
  })

  it('nothing due within 65 minutes of now: it stops (a post at 12:00 is the 11:00 check\'s)', async () => {
    const { h, posted, stopAt } = harness({ posts: [at(10, 10), at(12)] })
    await publishWake(h)
    expect(posted.map(p => p.due)).toEqual([at(10, 10)])
    expect(stopAt()).toBeLessThanOrEqual(16)
  })

  it('midnight: the 23:00 check posts what is due before midnight and stops; a post after midnight waits for 07:00', async () => {
    expect(shouldStart({ next_due_at: iso(at(24, 3)), held: false }, at(23))).toBe(false)
    const late = harness({ start: at(23), posts: [at(23, 30), at(24, 10)] })
    await publishWake(late.h)
    expect(late.posted.map(p => p.due)).toEqual([at(23, 30)])
    expect(late.stopAt()).toBeLessThanOrEqual(37)
    // A post due just before midnight still goes, on the tick after it.
    const edge = harness({ start: at(23), posts: [at(23, 58), at(24, 2)] })
    await publishWake(edge.h)
    expect(edge.posted.map(p => p.due)).toEqual([at(23, 58)])
    expect(edge.onTime()).toBe(true)
    expect(edge.stopAt()).toBeLessThanOrEqual(66)
    expect(nextMidnight(at(23, 30))).toBe(at(24))
  })

  it('MarkOS already running (the window or markos.mjs start): it never stops that server', async () => {
    const { h, calls } = harness({ posts: [NOW + 20 * MIN], running: true })
    expect(await publishWake(h)).toBe('running')
    expect(calls).toEqual(['start'])
  })

  it('a MarkOS window is open and start() replaced its server (a new build): the check hands it to the window and never stops it', async () => {
    const { h, calls } = harness({ posts: [at(10, 20)] })
    let adopted = 0
    expect(await publishWake({ ...h, windowOpen: () => true, adopt: async () => { adopted++; return true } })).toBe('window')
    expect(adopted).toBe(1)
    expect(calls).toEqual(['start'])
    // No window: it runs the job as usual.
    const plain = harness({ posts: [at(10, 20)] })
    expect(await publishWake({ ...plain.h, windowOpen: () => false, adopt: async () => { adopted++; return true } })).toBe('posted-check')
    expect(adopted).toBe(1)
    expect(readFileSync('scripts/markos.mjs', 'utf8').replace(/\r\n/g, '\n')).toMatch(/windowOpen, adopt, serverAlive: \(\) => \{ const pid = readPid\(SERVER_PID\); return Boolean\(pid && alive\(pid\)\) \},/)
  })

  it('opened meanwhile (markos.mjs open turned it into a normal server): the check leaves it running', async () => {
    const { h, calls } = harness({ posts: [at(10, 20), at(10, 50)], openedAt: at(10, 5) })
    expect(await publishWake(h)).toBe('opened')
    expect(calls).toEqual(['start'])
  })

  it('stopped from elsewhere (markos.mjs stop): the check exits without a stop of its own', async () => {
    const { h, calls } = harness({ posts: [at(10, 20)], goneAt: at(10, 5) })
    expect(await publishWake(h)).toBe('gone')
    expect(calls).toEqual(['start'])
    expect(await publishWake({ ...harness({ posts: [at(10, 20)], goneAt: at(10, 5) }).h, serverAlive: () => false })).toBe('gone')
  })

  it('a server that stops answering but whose process is alive is still this check\'s: it keeps looking, then stops it as hung', async () => {
    const { h, calls, stopAt } = harness({ posts: [at(10, 20)], goneAt: at(10, 5) })
    expect(await publishWake({ ...h, serverAlive: () => true })).toBe('posted-check')
    expect(calls[0]).toBe('start')
    expect(stopAt()).toBeGreaterThanOrEqual(14)
    expect(stopAt()).toBeLessThanOrEqual(16)
  })

  it('work still running in the server: the check waits for it, and still sees posts meanwhile', async () => {
    const { h, stopAt, posted } = harness({ posts: [at(10, 5)], busyUntil: at(10, 30), approve: [[at(10, 20), at(10, 28)]] })
    await publishWake(h)
    expect(posted.map(p => p.due)).toEqual([at(10, 5), at(10, 28)])
    expect(stopAt()).toBeGreaterThanOrEqual(30)
  })

  it('a post the claim won\'t take (still next a tick after its time): it stops waiting', async () => {
    const { h, stopAt } = harness({ posts: [at(10, 10)], neverPosts: true })
    await publishWake(h)
    expect(stopAt()).toBeLessThanOrEqual(16)
  })

  it('no next-post.json yet (an install from before 4b-3): starts MarkOS, as before', async () => {
    expect(shouldStart(null, NOW)).toBe(true)
    const { h, calls } = harness({ file: false })
    expect(await publishWake({ ...h, firstTickMs: 10_000 })).toBe('posted-check')
    expect(calls[0]).toBe('start')
    expect(calls[1]).toMatch(/^stop@/)
  })

  it('reads only what it needs, and an unreadable file counts as none', () => {
    expect(readNextPost('not json')).toBeNull()
    expect(readNextPost(JSON.stringify({ next_due_at: 5, held: 'yes' }))).toEqual({ next_due_at: null, held: false, at: null })
  })

  it('no handoff file any more: one check owns the job', () => {
    expect(readFileSync('scripts/publish-wake.mjs', 'utf8').replace(/\r\n/g, '\n')).not.toMatch(/publish-check/)
  })

  it('markos.mjs passes the start that says whether it started the server, and a stop that keeps an opened server', () => {
    const src = readFileSync('scripts/markos.mjs', 'utf8').replace(/\r\n/g, '\n')
    expect(src).toMatch(/\/\/ Database, build, server\. Returns true if this call started the server\./)
    expect(src).toMatch(/publishWake\(\{[\s\S]{0,200}start, health, sleep, say, stop: \(\) => stopIfIdle\(\{ keepOpened: true \}\)/)
    expect(src).toMatch(/if \(keepOpened\) \{ const h = await health\(\); if \(h && h\.noWake !== true\)/)
  })
})

describe('the Mac launch paths (final check)', () => {
  const sh = (f: string) => readFileSync(`scripts/${f}`, 'utf8').replace(/\r\n/g, '\n')
  it('lib-start.sh adopt_server: only a noWake server, the token through stdin, POST /api/opened', () => {
    const lib = sh('lib-start.sh')
    const fn = lib.slice(lib.indexOf('adopt_server() {'), lib.indexOf('\n}\n', lib.indexOf('adopt_server() {')))
    expect(fn).toMatch(/grep -q '"noWake":true' \|\| return 1/)
    expect(fn).toMatch(/printf 'header = "x-markos-token: %s"\\n' "\$TOKEN" \| curl -sf -K - [^\n]*-X POST [^\n]*--data "\$body" "\$URL\/api\/opened" \| grep -q '"adopted":true'/)
    expect(fn).not.toMatch(/-H "x-markos-token/)
  })
  it('the Desktop app adopts the post check\'s server before its window opens, and then owns it', () => {
    const app = sh('make-desktop-app.sh')
    const at = app.indexOf(`[ -z "$STARTED" ] && adopt_server '{}' && STARTED=1`)
    expect(at).toBeGreaterThan(app.indexOf('\nensure_server\n'))
    expect(at).toBeLessThan(app.indexOf('"$CHROME" --user-data-dir="$PROFILE"'))
    expect(app).toMatch(/PROFILE="\$HOME\/Library\/Application Support\/MarkOS\/Chrome"/)
  })
  it('the night shift adopts with night: true before it starts the night', () => {
    const night = sh('night-shift.sh')
    const at = night.indexOf(`[ -z "$STARTED" ] && adopt_server '{"night":true}' && STARTED=1`)
    expect(at).toBeGreaterThan(night.indexOf('\nensure_server\n'))
    expect(at).toBeLessThan(night.indexOf('"$URL/api/night"'))
  })
  it('markos.mjs never stops a server under the Desktop app\'s window, and leaves no server behind when the night fails to start', () => {
    const src = sh('markos.mjs')
    const win = src.slice(src.indexOf('function windowOpen()'), src.indexOf('\n}\n', src.indexOf('function windowOpen()')))
    expect(win).toMatch(/readPid\(WINDOW_LOCK\)/)
    expect(win).toMatch(/spawnSync\('pgrep', \['-f', `user-data-dir=\$\{path\.join\(SUPPORT, 'Chrome'\)\}`\]/)
    const stop = src.slice(src.indexOf('async function stopIfIdle('), src.indexOf('\n}\n', src.indexOf('async function stopIfIdle(')))
    expect(stop).toMatch(/if \(windowOpen\(\)\) \{ say/)
    expect(stop.indexOf('windowOpen()')).toBeLessThan(stop.indexOf('stopServer()'))
    expect(src).toMatch(/if \(!r \|\| !r\.ok\) \{\n[^\n]*\n {4}if \(started\) await stopIfIdle\(\)\n {4}die\("couldn't start the night shift\."\)/)
  })
})

describe('opening MarkOS on the post check\'s server (review 4b round 2, must-fix 2b)', () => {
  it('turns it into a normal server only when it is one the check started', async () => {
    let posts = 0
    const post = async () => { posts++; return { adopted: true } }
    expect(await adoptServer({ health: async () => null, post })).toBe(false)
    expect(await adoptServer({ health: async () => ({ noWake: false }), post })).toBe(false)
    expect(await adoptServer({ health: async () => ({}), post })).toBe(false)
    expect(posts).toBe(0)
    expect(await adoptServer({ health: async () => ({ noWake: true }), post })).toBe(true)
    expect(posts).toBe(1)
    expect(await adoptServer({ health: async () => ({ noWake: true }), post: async () => { throw new Error('down') } })).toBe(false)
    expect(await adoptServer({ health: async () => ({ noWake: true }), post: async () => ({ adopted: false }) })).toBe(false)
  })

  it('open adopts before the no-browser path and then owns the server; night and start adopt too', () => {
    const src = readFileSync('scripts/markos.mjs', 'utf8').replace(/\r\n/g, '\n')
    const open = src.slice(src.indexOf('async function open()'), src.indexOf('async function stop()'))
    expect(open.indexOf('const owned = started || await adopt()')).toBeGreaterThan(-1)
    expect(open.indexOf('const owned = started || await adopt()')).toBeLessThan(open.indexOf('if (!browser)'))
    expect(open).toMatch(/if \(owned\) \{/)
    expect(src).toMatch(/async function night\(\) \{[\s\S]{0,300}\n {2}const started = \(await start\(\)\) \|\| await adopt\(\{ night: true \}\)/)
    expect(src).toMatch(/start: async \(\) => \{ if \(!\(await start\(\)\)\) await adopt\(\)/)
    expect(src).toMatch(/fetch\(`\$\{URL\}\/api\/opened`, \{ method: 'POST', headers: \{ 'x-markos-token': localToken\(\), 'content-type': 'application\/json' \}, body: JSON\.stringify\(\{ night \}\)/)
  })
})
