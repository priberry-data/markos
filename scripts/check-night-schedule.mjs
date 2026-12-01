#!/usr/bin/env node
// Checks that install schedules the night shift on this computer (launchd on a Mac, a systemd
// user timer or cron on Linux, Task Scheduler on Windows), then removes what it made.
//
//   node scripts/check-night-schedule.mjs
//
// CI runs it on every OS. It is safe on a person's computer too:
// - a throwaway MARKOS_HOME (a new temp folder, never the one in the environment) and unused
//   ports, so the job gets its own name (an 8-character suffix) and never replaces, or removes,
//   a real install's night shift; it refuses to run if the name would be the usual one;
// - the job is set for 12 hours from now, so it can't fire while it exists;
// - `install --schedule-only` runs only the install's night-shift step: no database, no keys
//   written to .env.local, no build, no shortcut;
// - the job and the marker are removed afterwards, also on an error or Ctrl-C, and the check
//   fails if anything is left.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { logDir, supportDir } from './paths.mjs'
import { isOurCronLine, nightSchedule, postSchedule } from './night-schedule.mjs'

const REPO = path.resolve(import.meta.dirname, '..')
const SELF = path.join(REPO, 'scripts', 'markos.mjs')
const NODE = process.execPath
const IS_MAC = process.platform === 'darwin'
const IS_WIN = process.platform === 'win32'

// A short folder: Task Scheduler refuses a command over 261 characters, and the command carries
// this folder and the ports. RUNNER_TEMP is CI's (D:\a\_temp on Windows), shorter than %TEMP%.
const tmp = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP || os.tmpdir(), 'mk-night-'))
const hour = (new Date().getHours() + 12) % 24
const env = {
  ...process.env,
  MARKOS_HOME: tmp,
  MARKOS_PORT: '3291',
  MARKOS_PG_PORT: '56391',
  MARKOS_REST_PORT: '56390',
  MARKOS_NIGHT_HOUR: String(hour),
  // This check exists to schedule (CI turns install's scheduling off without it).
  MARKOS_FORCE_SCHEDULE: '1',
  MARKOS_NO_SHORTCUT: '1',
  MARKOS_NO_OPEN: '1',
}
delete env.MARKOS_NO_SCHEDULE

const support = supportDir(env)
const s = nightSchedule({
  node: NODE, self: SELF, log: path.join(logDir(env), 'night-shift.log'), hour, support,
  defaultSupport: supportDir({}, process.platform, os.homedir()), env,
})
// The second entry (Slice 4b-3): the hourly post check, scheduled and removed with the night.
const ps = postSchedule({
  node: NODE, self: SELF, log: path.join(logDir(env), 'post-check.log'), support,
  defaultSupport: supportDir({}, process.platform, os.homedir()), env,
})
const marker = path.join(support, 'night-schedule.json')
const plist = path.join(os.homedir(), 'Library', 'LaunchAgents', `${s.launchdLabel}.plist`)
const unitDir = path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'systemd', 'user')
const run = (cmd, args, opts = {}) => spawnSync(cmd, args, { encoding: 'utf8', windowsHide: true, ...opts })
const uid = () => process.getuid?.() ?? 0

function fail(msg) { console.error(`check-night-schedule: ${msg}`); process.exitCode = 1 }

// Never touch the usual job: every name must carry this temp folder's suffix.
const suffixed = /-[0-9a-f]{8}$/.test(s.launchdLabel) && /-[0-9a-f]{8}$/.test(s.unit)
  && / [0-9a-f]{8}$/.test(s.task) && /-[0-9a-f]{8}$/.test(s.cronTag)
if (!suffixed) {
  fs.rmSync(tmp, { recursive: true, force: true })
  console.error('check-night-schedule: refusing to run, the job would have the usual name.')
  process.exit(1)
}

if (IS_WIN && s.command.length > 261) {
  fs.rmSync(tmp, { recursive: true, force: true })
  console.error(`check-night-schedule: the task's command is ${s.command.length} characters; Task Scheduler takes at most 261. Run it from a shorter folder.`)
  process.exit(1)
}

/** Is the OS job there? (`how` is what the marker said, or every kind on this OS when unknown.) */
function jobExists(how) {
  if (IS_MAC) return fs.existsSync(plist) || run('launchctl', ['print', `gui/${uid()}/${s.launchdLabel}`]).status === 0
  if (IS_WIN) return run('schtasks', ['/Query', '/TN', s.task]).status === 0
  const files = [`${s.unit}.service`, `${s.unit}.timer`].some((f) => fs.existsSync(path.join(unitDir, f)))
  const cron = (run('crontab', ['-l']).stdout ?? '').split('\n').some((l) => isOurCronLine(l, s.cronTag))
  return how === 'systemd' ? files : how === 'cron' ? cron : files || cron
}

/** Checks the job is there and carries this install's folder and ports. */
const postPlist = path.join(os.homedir(), 'Library', 'LaunchAgents', `${ps.launchdLabel}.plist`)
function postJobExists() {
  if (IS_MAC) return fs.existsSync(postPlist) || run('launchctl', ['print', `gui/${uid()}/${ps.launchdLabel}`]).status === 0
  if (IS_WIN) return run('schtasks', ['/Query', '/TN', ps.task]).status === 0
  const files = [`${ps.unit}.service`, `${ps.unit}.timer`].some((f) => fs.existsSync(path.join(unitDir, f)))
  const cron = (run('crontab', ['-l']).stdout ?? '').split('\n').some((l) => isOurCronLine(l, ps.cronTag))
  return files || cron
}
function removePostJob() {
  if (IS_MAC) { run('launchctl', ['bootout', `gui/${uid()}/${ps.launchdLabel}`]); fs.rmSync(postPlist, { force: true }); return }
  if (IS_WIN) { run('schtasks', ['/Delete', '/TN', ps.task, '/F']); return }
  run('systemctl', ['--user', 'disable', '--now', `${ps.unit}.timer`])
  for (const f of [`${ps.unit}.service`, `${ps.unit}.timer`]) fs.rmSync(path.join(unitDir, f), { force: true })
  run('systemctl', ['--user', 'daemon-reload'])
  const current = run('crontab', ['-l']).stdout ?? ''
  if (current.split('\n').some((l) => isOurCronLine(l, ps.cronTag))) {
    run('crontab', ['-'], { input: current.split('\n').filter((l) => l && !isOurCronLine(l, ps.cronTag)).join('\n') + '\n' })
  }
}

function verify(how) {
  if (IS_MAC) {
    if (how !== 'launchd') return fail(`expected launchd, the marker says ${how}`)
    if (!fs.existsSync(plist)) return fail(`no launchd plist at ${plist}`)
    const xml = fs.readFileSync(plist, 'utf8')
    if (!xml.includes(`<string>${s.launchdLabel}</string>`)) fail('the plist has another label')
    if (!xml.includes(`<key>MARKOS_HOME</key><string>${support}</string>`)) fail('the plist does not carry this MARKOS_HOME')
    if (!xml.includes('<key>MARKOS_PORT</key><string>3291</string>')) fail('the plist does not carry MARKOS_PORT')
    // What the job itself uses: its log goes in this install's folder, not the usual install's.
    const log = path.join(logDir(env), `launchd-night-${s.launchdLabel.split('-').pop()}.log`)
    if (!xml.includes(`<key>StandardOutPath</key><string>${log}</string>`)) fail(`the plist does not log to ${log}`)
    if (!xml.includes(`<key>Hour</key><integer>${hour}</integer>`)) fail(`the plist is not set for ${hour}:00`)
    const p = run('launchctl', ['print', `gui/${uid()}/${s.launchdLabel}`])
    if (p.status !== 0) fail(`launchd has no job ${s.launchdLabel}: ${(p.stderr || p.stdout || '').trim()}`)
    return
  }
  if (IS_WIN) {
    if (how !== 'schtasks') return fail(`expected schtasks, the marker says ${how}`)
    const q = run('schtasks', ['/Query', '/TN', s.task, '/XML'])
    if (q.status !== 0) return fail(`Task Scheduler has no task "${s.task}": ${(q.stderr || q.stdout || '').trim()}`)
    if (!q.stdout.includes(path.basename(tmp))) fail('the task does not carry this MARKOS_HOME')
    // It must not count today's slot as missed: its start is in the future, and so is its next run.
    const start = /<StartBoundary>([^<]+)<\/StartBoundary>/.exec(q.stdout)?.[1]
    if (!start || !(new Date(start).getTime() > Date.now())) fail(`the task starts at ${start ?? '(none)'}, not after now`)
    const next = run('powershell', ['-NoProfile', '-Command', `(Get-ScheduledTaskInfo -TaskName '${s.task.replace(/'/g, "''")}').NextRunTime.ToString('o')`])
    const at = new Date((next.stdout ?? '').trim()).getTime()
    if (!(at > Date.now())) fail(`the task's next run is ${(next.stdout || next.stderr || '').trim() || 'unknown'}, not after now`)
    return
  }
  if (how === 'systemd') {
    for (const f of [`${s.unit}.service`, `${s.unit}.timer`]) {
      if (!fs.existsSync(path.join(unitDir, f))) fail(`no ${f} in ${unitDir}`)
    }
    const service = fs.readFileSync(path.join(unitDir, `${s.unit}.service`), 'utf8')
    if (!service.includes(`MARKOS_HOME=${support}`)) fail('the service does not carry this MARKOS_HOME')
    const e = run('systemctl', ['--user', 'is-enabled', `${s.unit}.timer`])
    if (e.stdout.trim() !== 'enabled') fail(`${s.unit}.timer is not enabled: ${(e.stdout + e.stderr).trim()}`)
    return
  }
  if (how === 'cron') {
    const line = (run('crontab', ['-l']).stdout ?? '').split('\n').find((l) => isOurCronLine(l, s.cronTag))
    if (!line) return fail(`no cron line tagged ${s.cronTag}`)
    if (!line.includes(`MARKOS_HOME=${support}`)) fail('the cron line does not carry this MARKOS_HOME')
    if (!line.startsWith(`0 ${hour} `)) fail(`the cron line is not set for ${hour}:00`)
    return
  }
  fail(`unexpected scheduler in the marker: ${how}`)
}

// Removes what this check made, by its suffixed names only: first the way a person would
// (night-shift remove), then directly if anything is left.
let cleaned = false
function cleanup() {
  if (cleaned) return
  cleaned = true
  const r = run(NODE, [SELF, 'night-shift', 'remove'], { cwd: REPO, env, stdio: 'inherit' })
  if (r.status !== 0) fail('night-shift remove failed')
  if (fs.existsSync(marker)) fail('night-shift remove left the schedule marker')
  if (jobExists()) {
    fail('night-shift remove left the job; removing it directly')
    if (IS_MAC) {
      run('launchctl', ['bootout', `gui/${uid()}/${s.launchdLabel}`])
      fs.rmSync(plist, { force: true })
    } else if (IS_WIN) {
      run('schtasks', ['/Delete', '/TN', s.task, '/F'])
    } else {
      run('systemctl', ['--user', 'disable', '--now', `${s.unit}.timer`])
      for (const f of [`${s.unit}.service`, `${s.unit}.timer`]) fs.rmSync(path.join(unitDir, f), { force: true })
      run('systemctl', ['--user', 'daemon-reload'])
      const current = run('crontab', ['-l']).stdout ?? ''
      if (current.split('\n').some((l) => isOurCronLine(l, s.cronTag))) {
        run('crontab', ['-'], { input: current.split('\n').filter((l) => l && !isOurCronLine(l, s.cronTag)).join('\n') + '\n' })
      }
    }
  }
  if (postJobExists()) {
    fail('night-shift remove left the hourly post check; removing it directly')
    removePostJob()
  }
  fs.rmSync(tmp, { recursive: true, force: true })
}
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { cleanup(); process.exit(130) })

try {
  console.log(`Scheduling a test night shift for ${hour}:00 in ${tmp} (job ${IS_MAC ? s.launchdLabel : IS_WIN ? s.task : s.unit})…`)
  const r = run(NODE, [SELF, 'install', '--schedule-only'], { cwd: REPO, env, stdio: 'inherit' })
  if (r.status !== 0) fail(`install --schedule-only exited ${r.status}`)
  if (!fs.existsSync(marker)) fail(`install wrote no schedule marker (${marker})`)
  else {
    const m = JSON.parse(fs.readFileSync(marker, 'utf8'))
    console.log('schedule marker', m)
    if (!m.how) fail('the marker says no scheduler')
    if (m.hour !== hour) fail(`the marker says ${m.hour}:00, expected ${hour}:00`)
    verify(m.how)
    if (!postJobExists()) fail(`install did not schedule the hourly post check (${IS_MAC ? ps.launchdLabel : IS_WIN ? ps.task : ps.unit})`)
  }
} catch (e) {
  fail(e instanceof Error ? e.message : String(e))
} finally {
  cleanup()
}
if (process.exitCode) process.exit(process.exitCode)
console.log('Night shift and the hourly post check: scheduled at install, checked and removed.')
