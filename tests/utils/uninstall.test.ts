import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DELETE_PHRASE, uninstall } from '../../scripts/uninstall.mjs'
import { nightSchedule } from '../../scripts/night-schedule.mjs'
import { readSource } from '../source'

// `markos.mjs uninstall` on each system, run against temp folders and a fake scheduler (launchd,
// Task Scheduler, systemd, cron), a fake process table and a fake prompt. Nothing here touches a
// real scheduler entry, process or Desktop.

const temps: string[] = []
afterEach(() => { for (const t of temps.splice(0)) fs.rmSync(t, { recursive: true, force: true }) })

type Opts = { platform: 'darwin' | 'win32' | 'linux', second?: boolean, args?: string[], env?: Record<string, string>, answer?: string, dbStops?: boolean, health?: { running: number } | null }

function setup(o: Opts) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mk-uninstall-'))
  temps.push(root)
  const home = path.join(root, 'home')
  const repo = path.join(root, 'markos')
  const self = path.join(repo, 'scripts', 'markos.mjs')
  const next = path.join(repo, 'node_modules', 'next', 'dist', 'bin', 'next')
  const defaultSupport = path.join(home, 'usual-support')
  const support = o.second ? path.join(root, 'second-home') : defaultSupport
  const log = path.join(support, 'logs')
  const env: Record<string, string> = { ...(o.second ? { MARKOS_HOME: support } : {}), ...o.env }
  for (const d of [home, path.join(repo, 'scripts'), support, log]) fs.mkdirSync(d, { recursive: true })
  const names = nightSchedule({ node: '/usr/bin/node', self, log: path.join(log, 'night-shift.log'), hour: 2, support, defaultSupport, env })

  // The install's files: the app's, then the founder's data.
  const put = (rel: string, text = 'x') => { const f = path.join(support, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text) }
  put('runtime/bin/postgrest'); put('runtime/node_modules/pg/native/bin/postgres'); put('node-path'); put('night-schedule.json', '{}')
  put('browser/Default/Cookies'); put('agent-workdir/x')
  put('native/data/PG_VERSION', '17'); put('native/superuser-password'); put('native/authenticator-password')
  put('jwt-secret'); put('local-token'); put('ai.json', '{}'); put('backups/markos-2026-11-30-0200.sql.gz')
  put('outside-keys.json', '{"products":{}}'); put('support-erased.json', '{}')
  put('ai-policy.json', '{}'); put('calendar/markos.ics', 'BEGIN:VCALENDAR')
  fs.writeFileSync(path.join(repo, '.env.local'), 'X=1\n')

  // A fake computer.
  const live = new Set<number>()
  const procs = new Map<number, string>()
  const cwds = new Map<number, string>()
  const programs: string[] = []
  const launchd = new Set<string>()
  const tasks = new Map<string, string>()
  const lnkArgs = new Map<string, string>()
  const state = { crontab: null as string | null, macWindow: false, timerActive: false, noUserBus: false }
  const calls: string[][] = []
  const said: string[] = []
  const asked: string[] = []
  const run = (cmd: string, args: string[], opts: { input?: string } = {}) => {
    calls.push([cmd, ...args])
    const ok = (stdout = '') => ({ status: 0, stdout, stderr: '' })
    const no = { status: 1, stdout: '', stderr: 'no' }
    if (cmd === 'launchctl') {
      const label = args[1].split('/').pop()!
      if (args[0] === 'print') return launchd.has(label) ? ok() : no
      if (args[0] === 'bootout') return launchd.delete(label) ? ok() : no
    }
    if (cmd === 'schtasks') {
      const name = args[args.indexOf('/TN') + 1]
      if (args[0] === '/Query') return tasks.has(name) ? ok(args.includes('/XML') ? `<Task><Actions><Exec><Command>/usr/bin/node</Command><Arguments>${tasks.get(name)}</Arguments></Exec></Actions></Task>` : '') : no
      if (args[0] === '/Delete') return tasks.delete(name) ? ok() : no
    }
    if (cmd === 'crontab') {
      if (args[0] === '-l') return state.crontab === null ? no : ok(state.crontab)
      if (args[0] === '-') { state.crontab = opts.input ?? ''; return ok() }
    }
    if (cmd === 'systemctl') {
      if (state.noUserBus) return { status: 1, stdout: '', stderr: 'Failed to connect to bus' }
      if (args[1] === 'is-active') return state.timerActive ? ok() : { status: 3, stdout: '', stderr: '' }
      return ok()
    }
    if (cmd === 'pgrep') return state.macWindow && args[1] === `user-data-dir=${path.join(support, 'Chrome')}` ? ok('999') : no
    if (cmd === 'ps') return ok(procs.get(Number(args[args.length - 1])) ?? '')
    if (cmd === 'powershell') {
      const command = args[args.length - 1]
      const pid = /ProcessId=(\d+)/.exec(command)
      if (pid) return ok(procs.get(Number(pid[1])) ?? '')
      const lnk = /CreateShortcut\('(.+)'\)/.exec(command)
      if (lnk) return lnkArgs.has(lnk[1]) ? ok(lnkArgs.get(lnk[1])) : no
    }
    if (args[0]?.endsWith('native-db.mjs') && args[1] === 'stop') {
      if (o.dbStops === false) return no
      const pm = path.join(support, 'native', 'data', 'postmaster.pid')
      if (fs.existsSync(pm)) { live.delete(Number(readSource(pm).split('\n')[0])); fs.rmSync(pm) }
      fs.rmSync(path.join(support, 'native', 'postgrest.pid'), { force: true })
      return ok()
    }
    return no
  }
  const ctx = (args = o.args ?? ['--yes'], answer = o.answer ?? '') => ({
    platform: o.platform, env, args, repo, self, node: '/usr/bin/node', next,
    support, defaultSupport, log, home, uid: 501,
    launchAgents: path.join(home, 'Library', 'LaunchAgents'),
    unitDir: path.join(home, '.config', 'systemd', 'user'),
    appsDir: path.join(home, '.local', 'share', 'applications'),
    desktop: () => path.join(home, 'Desktop'),
    backupDir: path.join(support, 'backups'),
    dockerInstall: false,
    run, alive: (pid: number) => live.has(pid), kill: (pid: number) => { live.delete(pid) },
    cwdOf: (pid: number) => cwds.get(pid) ?? null, programsUnder: (dir: string) => programs.filter((p) => p.startsWith(dir)),
    sleep: async () => {}, health: async () => o.health ?? null,
    ask: async (q: string) => { asked.push(q); return answer },
    say: (m: string) => { said.push(m) },
  })
  const has = (rel: string) => fs.existsSync(path.join(support, rel))
  // The night job as install makes it: it runs this copy (or `other`, another copy's markos.mjs).
  const job = (other?: string) => {
    const script = other ?? self
    if (o.platform === 'darwin') {
      const plist = path.join(home, 'Library', 'LaunchAgents', `${names.launchdLabel}.plist`)
      fs.mkdirSync(path.dirname(plist), { recursive: true })
      fs.writeFileSync(plist, `<plist><dict><key>Label</key><string>${names.launchdLabel}</string><key>ProgramArguments</key><array><string>/bin/zsh</string><string>${path.join(path.dirname(script), 'night-shift.sh')}</string></array></dict></plist>`)
      launchd.add(names.launchdLabel)
      return plist
    }
    // Windows and Linux: exactly what install writes (night-schedule.mjs), so the owner check
    // can't drift from it. Task Scheduler's XML splits off the program and escapes the quotes.
    const gen = nightSchedule({ node: '/usr/bin/node', self: script, log: path.join(log, 'night-shift.log'), hour: 2, support, defaultSupport, env })
    if (o.platform === 'win32') {
      tasks.set(names.task, gen.command.slice('"/usr/bin/node" '.length).replace(/&/g, '&amp;').replace(/"/g, '&quot;'))
      return names.task
    }
    const unitDir = path.join(home, '.config', 'systemd', 'user')
    fs.mkdirSync(unitDir, { recursive: true })
    fs.writeFileSync(path.join(unitDir, `${names.unit}.service`), gen.service)
    fs.writeFileSync(path.join(unitDir, `${names.unit}.timer`), '[Timer]\n')
    return path.join(unitDir, `${names.unit}.timer`)
  }
  return { root, home, repo, self, next, support, log, env, names, live, procs, cwds, programs, launchd, tasks, lnkArgs, state, calls, said, asked, ctx, has, job }
}

const dataKept = (t: ReturnType<typeof setup>) => {
  for (const rel of ['native/data/PG_VERSION', 'native/superuser-password', 'native/authenticator-password', 'jwt-secret', 'local-token', 'ai.json', 'outside-keys.json', 'support-erased.json', 'ai-policy.json', 'calendar/markos.ics', 'backups/markos-2026-11-30-0200.sql.gz']) {
    expect(t.has(rel), rel).toBe(true)
  }
  expect(fs.existsSync(path.join(t.repo, '.env.local'))).toBe(true)
}
const appGone = (t: ReturnType<typeof setup>) => {
  for (const rel of ['runtime', 'node-path', 'night-schedule.json', 'browser', 'agent-workdir']) expect(t.has(rel), rel).toBe(false)
}
const writes = (t: ReturnType<typeof setup>) => t.calls.filter((c) => (c[0] === 'launchctl' && c[1] === 'bootout') || (c[0] === 'schtasks' && c[1] === '/Delete') || (c[0] === 'crontab' && c[1] === '-') || (c[0] === 'systemctl' && c[2] === 'disable'))

describe('uninstall: Mac (launchd and the MarkOS app)', () => {
  it('removes the night job, the app and the database programs; keeps the data; a second run finds nothing', async () => {
    const t = setup({ platform: 'darwin', env: {} })
    const desk = path.join(t.root, 'desk')
    t.env.MARKOS_SHORTCUT_DIR = desk
    const plist = t.job()
    expect(plist).toBe(path.join(t.home, 'Library', 'LaunchAgents', 'local.markos.night-shift.plist'))
    const app = path.join(desk, 'MarkOS.app')
    fs.mkdirSync(path.join(app, 'Contents', 'MacOS'), { recursive: true })
    fs.writeFileSync(path.join(app, 'Contents', 'MacOS', 'MarkOS'), `#!/bin/zsh\nREPO="${t.repo}"\n`)

    const r = await uninstall(t.ctx())
    expect(r.code).toBe(0)
    expect(fs.existsSync(plist)).toBe(false)
    expect(t.launchd.size).toBe(0)
    expect(t.calls).toContainEqual(['launchctl', 'bootout', 'gui/501/local.markos.night-shift'])
    expect(fs.existsSync(app)).toBe(false)
    appGone(t)
    dataKept(t)
    const out = t.said.join('\n')
    expect(out).toMatch(/Removed:/)
    expect(out).toContain(plist)
    expect(out).toContain(path.join(t.support, 'native'))
    expect(out).toContain(t.repo)

    t.calls.length = 0; t.said.length = 0
    const again = await uninstall(t.ctx())
    expect(again.code).toBe(0)
    expect(again.removed).toEqual([])
    expect(writes(t)).toEqual([])
    expect(t.said.join('\n')).toMatch(/Nothing of MarkOS left to remove/)
  })

  it("a second install removes only its own suffixed job, and leaves the usual install's job and Desktop app", async () => {
    const t = setup({ platform: 'darwin', second: true })
    expect(t.names.launchdLabel).toMatch(/^local\.markos\.night-shift-[0-9a-f]{8}$/)
    const agents = path.join(t.home, 'Library', 'LaunchAgents')
    fs.mkdirSync(agents, { recursive: true })
    fs.writeFileSync(path.join(agents, 'local.markos.night-shift.plist'), '<plist/>'); t.launchd.add('local.markos.night-shift')
    t.job()
    // The usual Desktop app, even one opening this same code, belongs to the usual install.
    const app = path.join(t.home, 'Desktop', 'MarkOS.app')
    fs.mkdirSync(path.join(app, 'Contents', 'MacOS'), { recursive: true })
    fs.writeFileSync(path.join(app, 'Contents', 'MacOS', 'MarkOS'), `REPO="${t.repo}"\n`)

    const r = await uninstall(t.ctx())
    expect(r.code).toBe(0)
    expect(fs.existsSync(path.join(agents, `${t.names.launchdLabel}.plist`))).toBe(false)
    expect(fs.existsSync(path.join(agents, 'local.markos.night-shift.plist'))).toBe(true)
    expect(t.launchd.has('local.markos.night-shift')).toBe(true)
    expect(t.calls.some((c) => c[1] === 'bootout' && c[2].endsWith('/local.markos.night-shift'))).toBe(false)
    expect(fs.existsSync(app)).toBe(true)
    expect(r.left.join('\n')).toMatch(/opens the install in the usual folder/)
    dataKept(t)
  })

  it('leaves an app that opens another copy of MarkOS', async () => {
    const t = setup({ platform: 'darwin' })
    const app = path.join(t.root, 'desk', 'MarkOS.app')
    t.env.MARKOS_APP = app
    fs.mkdirSync(path.join(app, 'Contents', 'MacOS'), { recursive: true })
    fs.writeFileSync(path.join(app, 'Contents', 'MacOS', 'MarkOS'), 'REPO="/Users/someone/markos"\n')
    const r = await uninstall(t.ctx())
    expect(fs.existsSync(app)).toBe(true)
    expect(r.left.join('\n')).toMatch(/another copy of MarkOS/)
  })
})

describe('uninstall: Windows (Task Scheduler and the .lnk shortcut)', () => {
  it("removes this install's task, shortcut and icon, and only those", async () => {
    const t = setup({ platform: 'win32', second: true })
    expect(t.names.task).toMatch(/^MarkOS Night Shift [0-9a-f]{8}$/)
    t.job(); t.tasks.set('MarkOS Night Shift', '"C:\\other\\scripts\\markos.mjs" night')
    const desk = path.join(t.root, 'desk')
    t.env.MARKOS_SHORTCUT_DIR = desk
    fs.mkdirSync(desk, { recursive: true })
    const lnk = path.join(desk, 'MarkOS.lnk')
    fs.writeFileSync(lnk, 'lnk')
    t.lnkArgs.set(lnk, `"${t.self}" open`)
    fs.writeFileSync(path.join(t.support, 'markos.ico'), 'ico')

    const r = await uninstall(t.ctx())
    expect(r.code).toBe(0)
    expect(t.tasks.has(t.names.task)).toBe(false)
    expect(t.tasks.has('MarkOS Night Shift')).toBe(true)
    expect(fs.existsSync(lnk)).toBe(false)
    expect(t.has('markos.ico')).toBe(false)
    appGone(t)
    dataKept(t)
  })

  it('leaves a shortcut that opens another copy', async () => {
    const t = setup({ platform: 'win32' })
    const desk = path.join(t.home, 'Desktop')
    fs.mkdirSync(desk, { recursive: true })
    const lnk = path.join(desk, 'MarkOS.lnk')
    fs.writeFileSync(lnk, 'lnk')
    t.lnkArgs.set(lnk, '"C:\\Users\\a\\other\\scripts\\markos.mjs" open')
    const r = await uninstall(t.ctx())
    expect(fs.existsSync(lnk)).toBe(true)
    expect(r.left.join('\n')).toMatch(/another copy/)
  })
})

describe('uninstall: Linux (systemd user timer, cron, .desktop launchers)', () => {
  it("removes the systemd units and this install's cron line, keeps everyone else's lines", async () => {
    const t = setup({ platform: 'linux' })
    const unitDir = path.join(t.home, '.config', 'systemd', 'user')
    fs.mkdirSync(unitDir, { recursive: true })
    t.job()
    fs.writeFileSync(path.join(unitDir, 'markos-night-abcdef12.timer'), '[Unit]')
    t.state.crontab = [
      '0 6 * * * backup-my-photos',
      '0 2 * * * "/usr/bin/node" "/x/markos.mjs" night --set "MARKOS_HOME=/y" >> "/y/n.log" 2>&1 # markos-night-shift-abcdef12',
      t.names.cronLine,
      '',
    ].join('\n')
    // Launchers: the app menu's and the Desktop's open this copy; one in another folder doesn't.
    const menu = path.join(t.home, '.local', 'share', 'applications', 'markos.desktop')
    const desk = path.join(t.home, 'Desktop', 'markos.desktop')
    for (const f of [menu, desk]) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, `[Desktop Entry]\nExec="/usr/bin/node" "${t.self}" open\n`) }

    const r = await uninstall(t.ctx())
    expect(r.code).toBe(0)
    expect(fs.existsSync(path.join(unitDir, 'markos-night.service'))).toBe(false)
    expect(fs.existsSync(path.join(unitDir, 'markos-night.timer'))).toBe(false)
    expect(fs.existsSync(path.join(unitDir, 'markos-night-abcdef12.timer'))).toBe(true)
    expect(t.calls).toContainEqual(['systemctl', '--user', 'disable', '--now', 'markos-night.timer'])
    expect(t.state.crontab).toBe('0 6 * * * backup-my-photos\n0 2 * * * "/usr/bin/node" "/x/markos.mjs" night --set "MARKOS_HOME=/y" >> "/y/n.log" 2>&1 # markos-night-shift-abcdef12\n')
    expect(fs.existsSync(menu)).toBe(false)
    expect(fs.existsSync(desk)).toBe(false)
    appGone(t)
    dataKept(t)
  })

  it('no crontab and no units: nothing written to cron or systemd', async () => {
    const t = setup({ platform: 'linux' })
    const foreign = path.join(t.home, 'Desktop', 'markos.desktop')
    fs.mkdirSync(path.dirname(foreign), { recursive: true })
    fs.writeFileSync(foreign, '[Desktop Entry]\nExec="/usr/bin/node" "/opt/other/scripts/markos.mjs" open\n')
    const r = await uninstall(t.ctx())
    expect(r.code).toBe(0)
    expect(writes(t)).toEqual([])
    expect(fs.existsSync(foreign)).toBe(true)
  })
})

describe('uninstall: processes', () => {
  it("stops this copy's server and the database, then removes the programs", async () => {
    const t = setup({ platform: 'linux' })
    // What ps shows on Mac and Linux: Next.js renames its process. Its folder tells whose it is.
    t.live.add(4242); t.procs.set(4242, 'next-server (v16.4.6)'); t.cwds.set(4242, t.repo)
    fs.writeFileSync(path.join(t.log, 'server.pid'), '4242')
    t.live.add(5151); fs.writeFileSync(path.join(t.support, 'native', 'data', 'postmaster.pid'), '5151\n/data\n')
    fs.writeFileSync(path.join(t.support, 'native', 'postgrest.pid'), '6161')

    const r = await uninstall(t.ctx())
    expect(r.code).toBe(0)
    expect(t.live.has(4242)).toBe(false)
    expect(t.live.has(5151)).toBe(false)
    expect(t.calls.some((c) => c[1]?.endsWith('native-db.mjs') && c[2] === 'stop')).toBe(true)
    expect(t.has('runtime')).toBe(false)
    expect(r.removed.join('\n')).toMatch(/server \(process 4242\)/)
    dataKept(t)
  })

  it('never kills a reused pid that is not this MarkOS server', async () => {
    const t = setup({ platform: 'darwin' })
    t.live.add(4242); t.procs.set(4242, '/Applications/Some.app/Contents/MacOS/Some')
    fs.writeFileSync(path.join(t.log, 'server.pid'), '4242')
    const r = await uninstall(t.ctx())
    expect(t.live.has(4242)).toBe(true)
    expect(r.left.join('\n')).toMatch(/not a MarkOS server/)
  })

  it('a database that does not stop keeps its programs and fails the uninstall', async () => {
    const t = setup({ platform: 'linux', dbStops: false })
    t.live.add(5151); fs.writeFileSync(path.join(t.support, 'native', 'data', 'postmaster.pid'), '5151\n')
    const r = await uninstall(t.ctx())
    expect(r.code).toBe(1)
    expect(t.has('runtime')).toBe(true)
    expect(r.failed.join('\n')).toMatch(/database is still running/)
    dataKept(t)
  })

  it('refuses while the team is working, or while a MarkOS window is open', async () => {
    const busy = setup({ platform: 'linux', health: { running: 2 } })
    const r1 = await uninstall(busy.ctx())
    expect(r1.code).toBe(1)
    expect(busy.has('runtime')).toBe(true)

    const open = setup({ platform: 'win32' })
    open.live.add(777); fs.writeFileSync(path.join(open.support, 'window.lock'), '777')
    const r2 = await uninstall(open.ctx())
    expect(r2.code).toBe(1)
    expect(open.has('runtime')).toBe(true)

    // The Mac's Desktop app writes no lock file: its window is Chrome on MarkOS's own profile.
    const mac = setup({ platform: 'darwin' })
    fs.mkdirSync(path.join(mac.support, 'Chrome'))
    mac.state.macWindow = true
    const r3 = await uninstall(mac.ctx())
    expect(r3.code).toBe(1)
    expect(mac.has('runtime')).toBe(true)
    expect(mac.has('Chrome')).toBe(true)
    expect(mac.said.join('\n')).toMatch(/window is open/)
  })
})

describe('uninstall: asking, dry runs and --delete-data', () => {
  it('without --yes it asks, and anything but yes removes nothing', async () => {
    const t = setup({ platform: 'linux', args: [], answer: 'no' })
    const r = await uninstall(t.ctx())
    expect(t.asked.length).toBe(1)
    expect(r.code).toBe(1)
    expect(t.has('runtime')).toBe(true)
  })

  it('--dry-run lists and removes nothing', async () => {
    const t = setup({ platform: 'darwin', args: ['--dry-run'] })
    const r = await uninstall(t.ctx())
    expect(r.code).toBe(0)
    expect(r.planned.length).toBeGreaterThan(0)
    expect(t.has('runtime')).toBe(true)
    expect(t.asked).toEqual([])
  })

  it('--delete-data with the wrong phrase removes nothing, even with --yes', async () => {
    const t = setup({ platform: 'linux', args: ['--delete-data', '--yes'], answer: 'yes' })
    const r = await uninstall(t.ctx())
    expect(r.code).toBe(1)
    expect(t.asked.join()).toContain(DELETE_PHRASE)
    expect(t.has('runtime')).toBe(true)
    dataKept(t)
  })

  it('--delete-data with the phrase removes the data and the folder; backups kept elsewhere stay', async () => {
    const t = setup({ platform: 'win32', second: true, args: ['--delete-data'], answer: DELETE_PHRASE })
    const elsewhere = path.join(t.root, 'iCloud', 'MarkOS Backups')
    fs.mkdirSync(elsewhere, { recursive: true }); fs.writeFileSync(path.join(elsewhere, 'markos-old.sql.gz'), 'x')
    const c = { ...t.ctx(), backupDir: elsewhere }
    const r = await uninstall(c)
    expect(r.code).toBe(0)
    expect(fs.existsSync(t.support)).toBe(false)
    expect(fs.existsSync(path.join(elsewhere, 'markos-old.sql.gz'))).toBe(true)
    expect(r.kept.join('\n')).toContain(elsewhere)
    expect(fs.existsSync(path.join(t.repo, '.env.local'))).toBe(true)
  })

  it('the outside keys and the erase record are named as your data: kept by default, removed with --delete-data (review 6b)', async () => {
    const keys = 'your keys for outside services (inbox, GitHub, Stripe, Plausible)'
    const erased = 'the record of senders you erased'
    const keep = setup({ platform: 'linux', args: ['--yes'] })
    const r1 = await uninstall(keep.ctx())
    expect(r1.code).toBe(0)
    expect(r1.kept).toContain(`${keys}: ${path.join(keep.support, 'outside-keys.json')}`)
    expect(r1.kept).toContain(`${erased}: ${path.join(keep.support, 'support-erased.json')}`)
    dataKept(keep)
    const gone = setup({ platform: 'darwin', args: ['--delete-data'], answer: DELETE_PHRASE })
    const r2 = await uninstall(gone.ctx())
    expect(r2.code).toBe(0)
    expect(r2.removed).toContain(`${keys} (${path.join(gone.support, 'outside-keys.json')})`)
    expect(r2.removed).toContain(`${erased} (${path.join(gone.support, 'support-erased.json')})`)
    expect(gone.has('outside-keys.json')).toBe(false)
  })

  it('the team AI policy and the calendar file are named as your data: kept by default, removed with --delete-data (7c)', async () => {
    const policy = "your team's AI choices and each role's Test"
    const cal = 'the calendar file'
    const keep = setup({ platform: 'linux', args: ['--yes'] })
    const r1 = await uninstall(keep.ctx())
    expect(r1.code).toBe(0)
    expect(r1.kept).toContain(`${policy}: ${path.join(keep.support, 'ai-policy.json')}`)
    expect(r1.kept).toContain(`${cal}: ${path.join(keep.support, 'calendar')}`)
    dataKept(keep)
    const gone = setup({ platform: 'win32', args: ['--delete-data'], answer: DELETE_PHRASE })
    const r2 = await uninstall(gone.ctx())
    expect(r2.code).toBe(0)
    expect(r2.removed).toContain(`${policy} (${path.join(gone.support, 'ai-policy.json')})`)
    expect(r2.removed).toContain(`${cal} (${path.join(gone.support, 'calendar')})`)
    expect(gone.has('ai-policy.json')).toBe(false)
    expect(gone.has('calendar/markos.ics')).toBe(false)
  })

  it('unknown options change nothing', async () => {
    const t = setup({ platform: 'linux', args: ['--everything'] })
    const r = await uninstall(t.ctx())
    expect(r.code).toBe(2)
    expect(t.has('runtime')).toBe(true)
  })

  it('MARKOS_NO_SCHEDULE and MARKOS_NO_SHORTCUT: no scheduler or shortcut is touched', async () => {
    const t = setup({ platform: 'linux', env: { MARKOS_NO_SCHEDULE: '1', MARKOS_NO_SHORTCUT: '1' } })
    t.state.crontab = `0 2 * * * x # markos-night-shift\n`
    const menu = path.join(t.home, '.local', 'share', 'applications', 'markos.desktop')
    fs.mkdirSync(path.dirname(menu), { recursive: true }); fs.writeFileSync(menu, `Exec="/usr/bin/node" "${t.self}" open\n`)
    const r = await uninstall(t.ctx())
    expect(r.code).toBe(0)
    expect(t.calls.filter((c) => ['crontab', 'systemctl'].includes(c[0]))).toEqual([])
    expect(fs.existsSync(menu)).toBe(true)
    appGone(t)
  })
})

describe('uninstall: another copy of MarkOS on the same folder', () => {
  // Two checkouts sharing the usual folder (no MARKOS_HOME): the one that isn't running things
  // must not stop the other's database or delete the programs under its running server.
  const everythingStays = (t: ReturnType<typeof setup>, r: { code: number, removed: string[] }) => {
    expect(r.code).toBe(1)
    expect(r.removed).toEqual([])
    expect(writes(t)).toEqual([])
    expect(t.calls.some((c) => c[1]?.endsWith('native-db.mjs'))).toBe(false)
    for (const rel of ['runtime', 'browser', 'night-schedule.json']) expect(t.has(rel), rel).toBe(true)
    dataKept(t)
  }

  for (const platform of ['darwin', 'linux'] as const) {
    it(`${platform}: refuses everything when the running server is another checkout's`, async () => {
      const t = setup({ platform, args: ['--delete-data'], answer: DELETE_PHRASE })
      const other = path.join(t.root, 'live-markos')
      fs.mkdirSync(other)
      t.live.add(4242); t.procs.set(4242, 'next-server (v16.4.6)'); t.cwds.set(4242, other)
      fs.writeFileSync(path.join(t.log, 'server.pid'), '4242')
      t.live.add(5151); fs.writeFileSync(path.join(t.support, 'native', 'data', 'postmaster.pid'), '5151\n')
      t.job()
      const r = await uninstall(t.ctx())
      everythingStays(t, r)
      expect(t.live.has(4242)).toBe(true)
      expect(t.live.has(5151)).toBe(true)
      expect(t.said.join('\n')).toContain(`another copy's (${other})`)
      expect(t.said.join('\n')).toMatch(/MARKOS_HOME/)
      expect(t.asked).toEqual([])
    })
  }

  it("Windows: refuses when the server's command line names another checkout", async () => {
    const t = setup({ platform: 'win32' })
    t.live.add(4242); t.procs.set(4242, '"C:\\node.exe" "C:\\live\\markos\\node_modules\\next\\dist\\bin\\next" start -p 3001')
    fs.writeFileSync(path.join(t.log, 'server.pid'), '4242')
    const r = await uninstall(t.ctx())
    everythingStays(t, r)
    expect(t.live.has(4242)).toBe(true)
  })

  it("refuses when a MarkOS server's folder can't be read (can't tell whose it is)", async () => {
    const t = setup({ platform: 'linux' })
    t.live.add(4242); t.procs.set(4242, 'next-server (v16.4.6)')
    fs.writeFileSync(path.join(t.log, 'server.pid'), '4242')
    const r = await uninstall(t.ctx())
    everythingStays(t, r)
    expect(t.live.has(4242)).toBe(true)
  })

  it('a code folder reached through a symlink is still this copy', async () => {
    const t = setup({ platform: 'darwin' })
    const link = path.join(t.root, 'markos-link')
    fs.symlinkSync(t.repo, link)
    t.live.add(4242); t.procs.set(4242, 'next-server (v16.4.6)'); t.cwds.set(4242, link)
    fs.writeFileSync(path.join(t.log, 'server.pid'), '4242')
    const r = await uninstall(t.ctx())
    expect(r.code).toBe(0)
    expect(t.live.has(4242)).toBe(false)
  })

  for (const platform of ['darwin', 'win32', 'linux'] as const) {
    it(`${platform}: refuses everything when this install's night job runs another checkout`, async () => {
      const t = setup({ platform })
      const other = path.join(t.root, 'live-markos', 'scripts')
      fs.mkdirSync(other, { recursive: true })
      fs.writeFileSync(path.join(other, 'markos.mjs'), '')
      fs.writeFileSync(path.join(other, 'night-shift.sh'), '')
      t.job(path.join(other, 'markos.mjs'))
      const r = await uninstall(t.ctx())
      everythingStays(t, r)
      expect(t.said.join('\n')).toMatch(/runs another copy of MarkOS/)
      if (platform === 'darwin') expect(t.launchd.has(t.names.launchdLabel)).toBe(true)
      if (platform === 'win32') expect(t.tasks.has(t.names.task)).toBe(true)
    })
  }

  it('Linux: a cron line that runs another checkout stops it too', async () => {
    const t = setup({ platform: 'linux' })
    const other = path.join(t.root, 'live-markos', 'scripts', 'markos.mjs')
    fs.mkdirSync(path.dirname(other), { recursive: true }); fs.writeFileSync(other, '')
    t.state.crontab = `0 2 * * * "/usr/bin/node" "${other}" night >> "/x/night-shift.log" 2>&1 # markos-night-shift\n`
    const r = await uninstall(t.ctx())
    everythingStays(t, r)
  })

  it('a night job that runs a copy since deleted goes (it can run nothing)', async () => {
    const t = setup({ platform: 'linux' })
    const unit = t.job(path.join(t.root, 'deleted-markos', 'scripts', 'markos.mjs'))
    const r = await uninstall(t.ctx())
    expect(r.code).toBe(0)
    expect(fs.existsSync(unit)).toBe(false)
    expect(r.removed.join('\n')).toMatch(/no longer there/)
  })
})

describe("uninstall: only MarkOS's own folder", () => {
  it('refuses when MARKOS_HOME is the home folder or the code folder', async () => {
    for (const where of ['home', 'repo'] as const) {
      const t = setup({ platform: 'linux' })
      const support = where === 'home' ? t.home : t.repo
      fs.mkdirSync(path.join(support, 'runtime'), { recursive: true })
      fs.writeFileSync(path.join(support, 'local-token'), 'x')
      const r = await uninstall({ ...t.ctx(), support, log: path.join(support, 'logs') })
      expect(r.code).toBe(1)
      expect(fs.existsSync(path.join(support, 'runtime'))).toBe(true)
      expect(t.said.join('\n')).toMatch(/isn't a folder of MarkOS's own/)
    }
  })

  it("touches nothing in a folder without MarkOS's own files, even with --delete-data", async () => {
    const t = setup({ platform: 'linux', second: true, args: ['--delete-data'], answer: DELETE_PHRASE })
    for (const f of ['native', 'jwt-secret', 'local-token', 'ai.json', 'night-schedule.json']) fs.rmSync(path.join(t.support, f), { recursive: true, force: true })
    fs.writeFileSync(path.join(t.support, 'my-notes.txt'), 'mine')
    const r = await uninstall(t.ctx())
    expect(r.code).toBe(0)
    for (const rel of ['runtime', 'browser', 'backups', 'logs', 'my-notes.txt']) expect(t.has(rel), rel).toBe(true)
    expect(r.left.join('\n')).toMatch(/none of MarkOS's own files/)
  })

  it('a missing folder is simply nothing to remove', async () => {
    const t = setup({ platform: 'linux', second: true })
    fs.rmSync(t.support, { recursive: true, force: true })
    const r = await uninstall(t.ctx())
    expect(r.code).toBe(0)
    expect(t.said.join('\n')).toMatch(/Nothing of MarkOS left to remove/)
  })
})

describe('uninstall: what else is still running', () => {
  it('keeps the database programs while another database runs from them (a test database)', async () => {
    const t = setup({ platform: 'linux' })
    t.programs.push(path.join(t.support, 'runtime', 'node_modules', 'pg', 'native', 'bin', 'postgres'))
    const r = await uninstall(t.ctx())
    expect(r.code).toBe(1)
    expect(t.has('runtime')).toBe(true)
    expect(r.failed.join('\n')).toMatch(/programs still run from it/)
    expect(t.has('browser')).toBe(false)
    dataKept(t)
  })

  it("Linux: says so when systemctl --user can't reach the session (the timer may still fire)", async () => {
    const t = setup({ platform: 'linux' })
    const unit = t.job()
    t.state.noUserBus = true
    const r = await uninstall(t.ctx())
    expect(r.code).toBe(1)
    expect(fs.existsSync(unit)).toBe(false)
    expect(r.removed.join('\n')).not.toMatch(/systemd/)
    expect(r.failed.join('\n')).toMatch(/daemon-reload/)
  })

  it('Linux: a timer still active after removal is a failure, not a success', async () => {
    const t = setup({ platform: 'linux' })
    t.job()
    t.state.timerActive = true
    const r = await uninstall(t.ctx())
    expect(r.code).toBe(1)
    expect(r.failed.join('\n')).toMatch(/may still have the timer loaded/)
  })
})

describe('uninstall: a server no pid file names', () => {
  it('refuses when a MarkOS server answers on its port but no pid file names it (a dev server, another copy)', async () => {
    const t = setup({ platform: 'linux', health: { running: 0 } })
    const r = await uninstall(t.ctx())
    expect(r.code).toBe(1)
    expect(r.removed).toEqual([])
    expect(t.has('runtime')).toBe(true)
    expect(t.calls.some((c) => c[1]?.endsWith('native-db.mjs'))).toBe(false)
    expect(t.said.join('\n')).toMatch(/can't tell which copy of MarkOS started it/)
  })

  it("goes ahead when the server that answers is this copy's (its pid file names it)", async () => {
    const t = setup({ platform: 'darwin', health: { running: 0 } })
    t.live.add(4242); t.procs.set(4242, 'next-server (v16.4.6)'); t.cwds.set(4242, t.repo)
    fs.writeFileSync(path.join(t.log, 'server.pid'), '4242')
    const r = await uninstall(t.ctx())
    expect(r.code).toBe(0)
    expect(t.live.has(4242)).toBe(false)
  })
})
