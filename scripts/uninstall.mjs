// Takes MarkOS off this computer: the scheduled night shift, the Desktop shortcut (or Mac app),
// the server and database this install runs, and the database programs. Your data stays (the
// database, backups, settings, keys) unless you pass --delete-data and type the phrase.
//
//   node scripts/markos.mjs uninstall                 remove the app, keep your data
//   node scripts/markos.mjs uninstall --delete-data   remove your data too (asks you to type a phrase)
//   node scripts/markos.mjs uninstall --dry-run       only list what it would remove and keep
//   node scripts/markos.mjs uninstall --yes           don't ask before removing the app (never skips the phrase)
//
// markos.mjs passes everything in (the system, folders, a command runner, a prompt), so tests run
// every system's path with a fake scheduler and temp folders, never the real ones.
//
// Only what this install made goes:
// - the night job by this install's own names (night-schedule.mjs: a second install's suffix),
//   and only when it runs this copy of MarkOS;
// - a shortcut only when it opens this copy of MarkOS; a shortcut in the usual place is left for
//   the usual install when this one has its own folder (shortcuts don't carry MARKOS_HOME);
// - the server only by this install's pid file, and only if that process is this copy's server
//   (found by the folder it runs in: Next.js renames its process, so ps can't show its path);
// - the database through native-db.mjs, which works on this install's data folder and ports;
// - the support folder's files only when it is MarkOS's own (it holds MarkOS's marker files, and
//   isn't your home folder, a drive's root or the code folder);
// - the database programs only when nothing runs from them (a test database can).
// If another copy of MarkOS uses this install's folder (its server is running, or the night job
// runs it), nothing is removed: uninstall from that copy, or give this copy its own MARKOS_HOME.
// The same when a MarkOS server answers on this install's port and no pid file names it.
// Nothing outside this install's folders is deleted, even with --delete-data: backups kept
// elsewhere (iCloud Drive, MARKOS_BACKUP_DIR) and the code folder (with .env.local) are listed
// for you to delete yourself.
import fs from 'node:fs'
import path from 'node:path'
import { nightSchedule, postSchedule } from './night-schedule.mjs'

export const DELETE_PHRASE = 'delete my MarkOS data'
export const FLAGS = ['--delete-data', '--dry-run', '--yes']
// Windows can keep a program's files locked for a moment after the program ends.
const RETRY = { maxRetries: 5, retryDelay: 200 }

/** The app's own files in the support folder: removed by every uninstall. */
const APP_FILES = ['runtime', 'agent-workdir', 'browser', 'Chrome', 'markos.ico', 'node-path', 'night-schedule.json', 'window.lock']
/** Files only MarkOS's own folder holds: without one, nothing in the folder is touched. */
const MARKERS = ['native/data/PG_VERSION', 'local-token', 'jwt-secret', 'night-schedule.json', 'ai.json']
/** Your data in the support folder: kept unless --delete-data. */
const DATA_FILES = [
  ['native', 'the database (and the passwords it opens with)'],
  ['jwt-secret', "the database's signing secret"],
  ['local-token', 'the local token'],
  ['ai.json', 'your AI settings and keys'],
  ['outside-keys.json', 'your keys for outside services (inbox, GitHub, Stripe, Plausible)'],
  ['support-erased.json', 'the record of senders you erased'],
  ['ai-policy.json', "your team's AI choices and each role's Test"],
  ['calendar', 'the calendar file'],
  ['backups', 'backups'],
  ['restored', 'the restore marker'],
]

/**
 * @typedef {{ status: number | null, stdout?: string, stderr?: string }} RunResult
 * @typedef {{
 *   platform: string, env: Record<string, string | undefined>, args: string[],
 *   repo: string, self: string, node: string, next: string,
 *   support: string, defaultSupport: string, log: string, home: string, uid: number,
 *   launchAgents: string, unitDir: string, appsDir: string, desktop: () => string, backupDir: string,
 *   dockerInstall: boolean,
 *   run: (cmd: string, args: string[], opts?: { input?: string, env?: Record<string, string | undefined> }) => RunResult,
 *   alive: (pid: number) => boolean, kill: (pid: number) => void, sleep: (ms: number) => Promise<void>,
 *   cwdOf: (pid: number) => string | null, programsUnder: (dir: string) => string[],
 *   health: () => Promise<{ running?: number } | null>,
 *   ask: (question: string) => Promise<string>, say: (msg: string) => void,
 * }} Ctx
 */

/** @param {string[]} args @returns {{ deleteData: boolean, dryRun: boolean, yes: boolean, unknown: string[] }} */
export function parseFlags(args) {
  return {
    deleteData: args.includes('--delete-data'),
    dryRun: args.includes('--dry-run'),
    yes: args.includes('--yes'),
    unknown: args.filter((a) => !FLAGS.includes(a)),
  }
}

const exists = (p) => { try { fs.lstatSync(p); return true } catch { return false } }
const read = (p) => { try { return fs.readFileSync(p, 'utf8') } catch { return '' } }
const readPid = (file) => { const n = Number(read(file).trim().split('\n')[0]); return Number.isInteger(n) && n > 0 ? n : null }
const inside = (child, parent) => { const r = path.relative(parent, child); return r !== '' && !r.startsWith('..') && !path.isAbsolute(r) }

/**
 * Works out what this install has on the computer, then (unless dryRun) removes it.
 * @param {Ctx} c
 * @returns {Promise<{ code: number, removed: string[], kept: string[], left: string[], failed: string[], planned: string[] }>}
 */
export async function uninstall(c) {
  const flags = parseFlags(c.args)
  const removed = [], kept = [], left = [], failed = [], planned = []
  const out = (code) => ({ code, removed, kept, left, failed, planned })
  if (flags.unknown.length) { c.say(`Unknown option ${flags.unknown.join(' ')}. Options: ${FLAGS.join(' ')}`); return out(2) }
  const IS_WIN = c.platform === 'win32', IS_MAC = c.platform === 'darwin'
  const s = nightSchedule({ node: c.node, self: c.self, log: path.join(c.log, 'night-shift.log'), hour: 2, support: c.support, defaultSupport: c.defaultSupport, env: c.env })
  const usualInstall = s.unit === 'markos-night'
  const refuse = (msg) => { c.say(`${msg} Nothing was removed.`); return out(1) }
  // Paths compared as real paths (a symlinked code folder, /tmp on a Mac), and on Windows in any case.
  const real = (p) => { try { return fs.realpathSync(p) } catch { return p } }
  const same = (a, b) => { const [x, y] = [real(a), real(b)]; return IS_WIN ? x.toLowerCase() === y.toLowerCase() : x === y }

  // Never a folder that isn't MarkOS's own (MARKOS_HOME pointed at your home folder, say).
  if (exists(c.support) && ([c.home, c.repo, path.parse(c.support).root].some((d) => same(c.support, d)) || inside(real(c.repo), real(c.support)) || inside(real(c.home), real(c.support)))) {
    return refuse(`This install's folder is ${c.support}, which isn't a folder of MarkOS's own (MARKOS_HOME?). Point MARKOS_HOME at MarkOS's folder, then run uninstall again.`)
  }
  const ownFolder = MARKERS.some((m) => exists(path.join(c.support, m)))

  // Never under work in progress or an open MarkOS window.
  const win = readPid(path.join(c.support, 'window.lock'))
  // The Mac's Desktop app writes no lock: its window is Chrome on this profile (as lib-start.sh checks).
  const macWindow = IS_MAC && c.run('pgrep', ['-f', `user-data-dir=${path.join(c.support, 'Chrome')}`]).status === 0
  if ((win && c.alive(win)) || macWindow) return refuse('A MarkOS window is open. Close it, then run uninstall again.')
  const h = await c.health()
  if (h && (h.running ?? 0) > 0) return refuse(`The team is working right now (${h.running} in progress). Let it finish (or press Pause), then run uninstall again.`)

  // The server this install's pid file names: this copy's (stopped below), another copy's (then
  // that copy uses this folder: nothing is removed), or a reused pid (left alone).
  const serverPid = path.join(c.log, 'server.pid')
  const pid = readPid(serverPid)
  let ourServer = null
  if (pid && c.alive(pid)) {
    const cmd = (IS_WIN
      ? c.run('powershell', ['-NoProfile', '-Command', `(Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}').CommandLine`]).stdout
      : c.run('ps', ['-o', 'command=', '-p', String(pid)]).stdout) ?? ''
    // Windows keeps the real command line. On Mac and Linux, Next.js renames the process
    // ("next-server (vX)"), so the folder it runs in tells whose it is.
    const cwd = IS_WIN ? null : c.cwdOf(pid)
    const byCmd = IS_WIN ? cmd.toLowerCase().includes(c.next.toLowerCase()) : cmd.includes(c.next)
    const isNext = /next-server|next[\\/]dist[\\/]bin[\\/]next/i.test(cmd)
    if (byCmd || (isNext && cwd !== null && same(cwd, c.repo))) ourServer = pid
    else if (isNext) {
      const whose = IS_WIN ? cmd.trim() : cwd
      return refuse(whose
        ? `The MarkOS server running now (process ${pid}) is another copy's (${whose}), and that copy uses this install's folder (${c.support}). Uninstall from that copy, or give this copy a folder of its own with MARKOS_HOME.`
        : `A MarkOS server is running (process ${pid}) and uninstall can't tell which copy of MarkOS it is. Stop it (node scripts/markos.mjs stop, from the copy that started it), then run uninstall again.`)
    } else left.push(`process ${pid} from ${serverPid}: not a MarkOS server, so not stopped`)
  }
  // A MarkOS server answers on this install's port, but no pid file names it (a dev server, or
  // one another copy started): it would lose its database and programs under it.
  if (h && !ourServer) {
    return refuse(`A MarkOS server answers on this install's port, and uninstall can't tell which copy of MarkOS started it. Stop it (node scripts/markos.mjs stop, from the copy that started it, or close its terminal), then run uninstall again.`)
  }

  // ---- what is here ------------------------------------------------------------------------
  /** @type {{ what: string, remove: () => Promise<boolean | null> | boolean | null }[]} */
  const steps = []

  // 1. The night job, by this install's names, and only when it runs this copy of MarkOS. A job
  //    under this install's name that runs another copy means that copy uses this folder: then
  //    nothing is removed. One that runs a copy since deleted can't run at all, so it goes.
  const unxml = (v) => v.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')
  /** @returns {{ who: 'ours' | 'gone' | 'other' | 'unknown', path?: string }} */
  const owner = (found, mine) => {
    if (!found) return { who: 'unknown' }
    if (same(found, mine)) return { who: 'ours' }
    return exists(found) ? { who: 'other', path: found } : { who: 'gone', path: found }
  }
  /** @type {{ what: string, o: { who: string, path?: string } }[]} */
  const jobs = []
  const addJob = (what, o, remove) => {
    jobs.push({ what, o })
    steps.push({ what: o.who === 'gone' ? `${what}, which ran ${o.path} (no longer there)` : what, remove })
  }
  // Both scheduled entries (Slice 4b-3): the night shift and the hourly post check.
  const entries = [
    { name: 'night shift', s,
      // The plist names the code folder's night-shift.sh (install-night-shift.sh); launchd's own
      // description does too, one argument per line.
      macNamed: (plist, printed) => /<string>([^<]*[\\/]scripts[\\/]night-shift\.sh)<\/string>/.exec(plist)?.[1] ?? /^\s*(\/.*\/scripts\/night-shift\.sh)\s*$/m.exec(printed)?.[1],
      macOwn: path.join(c.repo, 'scripts', 'night-shift.sh'), cronSelf: /"[^"]*" "([^"]+)" night/ },
    { name: 'hourly post check', s: postSchedule({ node: c.node, self: c.self, log: path.join(c.log, 'post-check.log'), support: c.support, defaultSupport: c.defaultSupport, env: c.env }),
      // Its plist runs node with the code folder's markos.mjs publish.
      macNamed: (plist, printed) => /<string>([^<]*[\\/]scripts[\\/]markos\.mjs)<\/string>/.exec(plist)?.[1] ?? /^\s*(\/.*\/scripts\/markos\.mjs)\s*$/m.exec(printed)?.[1],
      macOwn: c.self, cronSelf: /"[^"]*" "([^"]+)" publish/ },
  ]
  if (c.env.MARKOS_NO_SCHEDULE) left.push('the night-shift schedule: not checked (MARKOS_NO_SCHEDULE)')
  else for (const e of entries) {
    const s = e.s
    if (IS_MAC) {
      const plist = path.join(c.launchAgents, `${s.launchdLabel}.plist`)
      const print = c.run('launchctl', ['print', `gui/${c.uid}/${s.launchdLabel}`])
      const loaded = print.status === 0
      if (loaded || exists(plist)) {
        // The plist names the code folder's night-shift.sh (install-night-shift.sh); launchd's own
        // description does too, one argument per line.
        const named = e.macNamed(read(plist), print.stdout ?? '')
        addJob(`${e.name} (launchd ${s.launchdLabel}, ${plist})`, owner(named && unxml(named), e.macOwn), () => {
          if (loaded) c.run('launchctl', ['bootout', `gui/${c.uid}/${s.launchdLabel}`])
          fs.rmSync(plist, { force: true })
          return !exists(plist) && c.run('launchctl', ['print', `gui/${c.uid}/${s.launchdLabel}`]).status !== 0
        })
      }
    } else if (IS_WIN) {
      if (c.run('schtasks', ['/Query', '/TN', s.task]).status === 0) {
        const xml = unxml(c.run('schtasks', ['/Query', '/TN', s.task, '/XML']).stdout ?? '')
        // The task's Arguments start with "<code folder>\scripts\markos.mjs" (night-schedule.mjs).
        const named = /"([^"<>\r\n]*?markos\.mjs)"/i.exec(xml)?.[1]
        addJob(`${e.name} (Task Scheduler "${s.task}")`, owner(named, c.self),
          () => c.run('schtasks', ['/Delete', '/TN', s.task, '/F']).status === 0)
      }
    } else {
      // Linux: the install used a systemd user timer or cron; look for both (the marker can be stale).
      const service = path.join(c.unitDir, `${s.unit}.service`)
      const units = [service, path.join(c.unitDir, `${s.unit}.timer`)].filter(exists)
      if (units.length) {
        // A timer without its service runs nothing: a leftover.
        const o = exists(service) ? owner(/^ExecStart="[^"]*" "([^"]+)"/m.exec(read(service))?.[1], c.self) : { who: 'ours' }
        const what = `${e.name} (systemd user timer ${s.unit}.timer, ${units.join(', ')})`
        addJob(what, o, () => {
          const off = c.run('systemctl', ['--user', 'disable', '--now', `${s.unit}.timer`])
          for (const f of units) fs.rmSync(f, { force: true })
          const reload = c.run('systemctl', ['--user', 'daemon-reload'])
          const active = c.run('systemctl', ['--user', 'is-active', '--quiet', `${s.unit}.timer`])
          if (units.some(exists)) return false
          // Without a user session (sudo -u, some SSH or container sessions), systemctl --user
          // can't reach the user's manager, and the timer stays loaded until it reloads.
          if (off.status !== 0 || reload.status !== 0 || active.status === 0) {
            failed.push(`${what}: the files are gone, but systemd may still have the timer loaded (systemctl --user couldn't reach your session). Run: systemctl --user daemon-reload && systemctl --user stop ${s.unit}.timer, or log out and back in.`)
            return null
          }
          return true
        })
      }
      const cron = c.run('crontab', ['-l'])
      const lines = cron.status === 0 ? (cron.stdout ?? '').split('\n') : []
      const ours = (l) => l.trimEnd().endsWith(s.cronTag)
      const line = lines.find(ours)
      if (line) {
        addJob(`${e.name} (cron line tagged "${s.cronTag}")`, owner(e.cronSelf.exec(line)?.[1], c.self), () => {
          // Re-read just before writing, and drop only our line.
          const now = c.run('crontab', ['-l'])
          if (now.status !== 0) return false
          const kept = (now.stdout ?? '').split('\n').filter((l) => l && !ours(l))
          return c.run('crontab', ['-'], { input: kept.length ? kept.join('\n') + '\n' : '' }).status === 0
        })
      }
    }
  }
  const foreign = jobs.find((j) => j.o.who === 'other' || j.o.who === 'unknown')
  if (foreign) {
    return refuse(foreign.o.who === 'other'
      ? `This install's ${foreign.what} runs another copy of MarkOS (${foreign.o.path}), so that copy uses this install's folder (${c.support}). Uninstall from that copy, or give this copy a folder of its own with MARKOS_HOME.`
      : `uninstall can't tell which copy of MarkOS this install's ${foreign.what} runs. Remove it from the copy that made it (node scripts/markos.mjs night-shift remove), then run uninstall again.`)
  }

  // 2. The server, when it is this copy's (checked above).
  if (ourServer) {
    steps.push({
      what: `the MarkOS server (process ${ourServer})`,
      remove: async () => {
        try { c.kill(ourServer) } catch { /* already gone */ }
        for (let i = 0; i < 20 && c.alive(ourServer); i++) await c.sleep(250)
        if (c.alive(ourServer)) return false
        fs.rmSync(serverPid, { force: true })
        return true
      },
    })
  }

  // 3. The database: stopped through native-db.mjs (this install's data folder and ports).
  const data = path.join(c.support, 'native', 'data')
  const pgPid = () => { const p = readPid(path.join(data, 'postmaster.pid')); return p && c.alive(p) ? p : null }
  let dbDown = true
  if (c.dockerInstall) left.push('the database: this install keeps it in Docker (Supabase). Nothing in Docker was touched.')
  else if (ownFolder && (pgPid() || exists(path.join(c.support, 'native', 'postgrest.pid')))) {
    dbDown = false
    steps.push({
      what: `the database (Postgres and PostgREST, ${path.join(c.support, 'native')})`,
      remove: () => {
        c.run(c.node, [path.join(c.repo, 'scripts', 'native-db.mjs'), 'stop'], { env: c.env })
        dbDown = !pgPid()
        return dbDown
      },
    })
  }

  // 4. The shortcut, only when it opens this copy of MarkOS.
  /** @param {string} file @param {boolean} chosen  in a folder this run was given (not the usual place) */
  const shortcut = (file, chosen, ownedBy) => {
    if (!exists(file)) return
    if (!usualInstall && !chosen) { left.push(`${file}: it opens the install in the usual folder, not this one`); return }
    if (!ownedBy()) { left.push(`${file}: it opens another copy of MarkOS`); return }
    steps.push({ what: `the shortcut ${file}`, remove: () => { fs.rmSync(file, { recursive: true, force: true, ...RETRY }); return !exists(file) } })
  }
  if (c.env.MARKOS_NO_SHORTCUT) left.push('the Desktop shortcut: not checked (MARKOS_NO_SHORTCUT)')
  else if (IS_MAC) {
    const chosen = Boolean(c.env.MARKOS_APP || c.env.MARKOS_SHORTCUT_DIR)
    const app = c.env.MARKOS_APP || path.join(c.env.MARKOS_SHORTCUT_DIR || path.join(c.home, 'Desktop'), 'MarkOS.app')
    // The launcher names its code folder on a REPO="…" line (make-desktop-app.sh); compared as real
    // paths, since the shell may have written it through a symlink.
    shortcut(app, chosen, () => read(path.join(app, 'Contents', 'MacOS', 'MarkOS')).split('\n')
      .some((l) => { const m = /^REPO="(.*)"$/.exec(l); return Boolean(m) && same(m[1], c.repo) }))
  } else if (IS_WIN) {
    const lnk = path.join(c.env.MARKOS_SHORTCUT_DIR || c.desktop(), 'MarkOS.lnk')
    shortcut(lnk, Boolean(c.env.MARKOS_SHORTCUT_DIR), () => {
      const q = (v) => `'${v.replace(/'/g, "''")}'`
      const r = c.run('powershell', ['-NoProfile', '-Command', `(New-Object -ComObject WScript.Shell).CreateShortcut(${q(lnk)}).Arguments`])
      return r.status === 0 && (r.stdout ?? '').toLowerCase().includes(`"${c.self}" open`.toLowerCase())
    })
  } else {
    const ours = (f) => () => read(f).split('\n').some((l) => l.startsWith('Exec=') && l.includes(`"${c.self}" open`))
    const menu = path.join(c.appsDir, 'markos.desktop')
    shortcut(menu, false, ours(menu))
    const desk = path.join(c.env.MARKOS_SHORTCUT_DIR || c.desktop(), 'markos.desktop')
    if (desk !== menu) shortcut(desk, Boolean(c.env.MARKOS_SHORTCUT_DIR), ours(desk))
  }

  // 5. The app's own files in the support folder (the database programs, the window's profile…),
  //    only when the folder is MarkOS's own.
  const inFolder = [...APP_FILES, ...DATA_FILES.map(([f]) => f)].filter((f) => exists(path.join(c.support, f)))
  if (!ownFolder && inFolder.length) {
    left.push(`${c.support}: it holds ${inFolder.join(', ')}, but none of MarkOS's own files (its database, token or settings), so nothing in it was touched`)
  }
  for (const f of ownFolder ? APP_FILES : []) {
    const p = path.join(c.support, f)
    if (!exists(p)) continue
    const what = f === 'runtime' ? `the database programs (${p})` : p
    steps.push({
      what,
      remove: () => {
        // Programs a running database still uses stay until it is stopped: this install's, or
        // another one running from the same programs (a test database, say).
        if (f === 'runtime' && !dbDown) { failed.push(`${p}: kept, because the database is still running`); return null }
        if (f === 'runtime') {
          const users = c.programsUnder(p)
          if (users.length) { failed.push(`${p}: kept, because programs still run from it (${users.join(', ')}). Stop them, then run uninstall again.`); return null }
        }
        fs.rmSync(p, { recursive: true, force: true, ...RETRY })
        return !exists(p)
      },
    })
  }

  // 6. Your data: only with --delete-data, only inside this install's folders.
  const keptData = (ownFolder ? DATA_FILES : []).map(([f, label]) => [path.join(c.support, f), label]).filter(([p]) => exists(p))
  if (exists(c.log) && (ownFolder || !inside(c.log, c.support))) keptData.push([c.log, 'logs'])
  const backupsElsewhere = c.backupDir && !inside(c.backupDir, c.support) && exists(c.backupDir) ? c.backupDir : null
  if (flags.deleteData) {
    for (const [p, label] of keptData) {
      steps.push({ what: `${label} (${p})`, remove: () => { if (!dbDown && p.endsWith('native')) { failed.push(`${p}: kept, because the database is still running`); return null } fs.rmSync(p, { recursive: true, force: true, ...RETRY }); return !exists(p) } })
    }
  }

  // ---- show, confirm, remove -----------------------------------------------------------------
  for (const st of steps) planned.push(st.what)
  const env = path.join(c.repo, '.env.local')
  const keepNotes = () => {
    if (!flags.deleteData) for (const [p, label] of keptData) kept.push(`${label}: ${p}`)
    if (backupsElsewhere) kept.push(`backups outside MarkOS's folder: ${backupsElsewhere} (delete them yourself if you want them gone)`)
    if (exists(env)) kept.push(`your keys in ${env}`)
    kept.push(`the MarkOS code: ${c.repo} (delete this folder yourself to remove it${exists(env) ? ', with .env.local' : ''})`)
  }

  if (!steps.length) {
    keepNotes()
    report(c, { removed, kept, left, failed, nothing: true })
    return out(0)
  }
  c.say(flags.dryRun ? 'MarkOS uninstall would remove:' : 'MarkOS uninstall will remove:')
  for (const w of planned) c.say(`  - ${w}`)
  if (!flags.deleteData) c.say(`Your data stays${keptData.length ? ` (${keptData.map(([p]) => p).join(', ')})` : ''}. Add --delete-data to remove it too.`)
  if (flags.dryRun) { keepNotes(); report(c, { removed, kept, left, failed, dry: true }); return out(0) }

  if (flags.deleteData) {
    c.say(`\nThis deletes your MarkOS data on this computer for good: the database, its keys, your settings, your keys for outside services${keptData.some(([p]) => p.endsWith('backups')) ? ' and the backups in its folder' : ''}.`)
    const typed = (await c.ask(`Type "${DELETE_PHRASE}" to continue: `)).trim()
    if (typed !== DELETE_PHRASE) { c.say('That was not the phrase. Nothing was removed.'); return out(1) }
  } else if (!flags.yes) {
    const ok = (await c.ask('Type yes to continue: ')).trim().toLowerCase()
    if (ok !== 'yes') { c.say('Cancelled. Nothing was removed.'); return out(1) }
  }

  for (const st of steps) {
    let ok
    try { ok = await st.remove() } catch (e) { ok = false; failed.push(`${st.what}: ${e instanceof Error ? e.message : String(e)}`); continue }
    if (ok === null) continue // the step recorded why it was skipped
    if (ok) removed.push(st.what)
    else failed.push(st.what)
  }
  // --delete-data: the support folder goes too, once nothing is left in it.
  if (flags.deleteData && ownFolder && exists(c.support)) {
    let rest = []
    try { rest = fs.readdirSync(c.support) } catch { /* unreadable */ }
    if (!rest.length) { try { fs.rmdirSync(c.support); removed.push(`the empty folder ${c.support}`) } catch { /* keep */ } }
    else left.push(`${c.support}: left in place, it still holds ${rest.join(', ')}`)
  }
  keepNotes()
  report(c, { removed, kept, left, failed })
  return out(failed.length ? 1 : 0)
}

function report(c, { removed, kept, left, failed, nothing = false, dry = false }) {
  if (nothing) c.say('Nothing of MarkOS left to remove on this computer.')
  if (removed.length) { c.say('\nRemoved:'); for (const r of removed) c.say(`  - ${r}`) }
  if (failed.length) { c.say("\nCouldn't remove:"); for (const r of failed) c.say(`  ! ${r}`) }
  if (left.length) { c.say('\nLeft alone:'); for (const r of left) c.say(`  - ${r}`) }
  if (kept.length) { c.say(dry ? '\nWould keep:' : '\nKept:'); for (const r of kept) c.say(`  - ${r}`) }
}
