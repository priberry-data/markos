import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { applySettings, isOurCronLine, nightSchedule, POST_HOURS, postSchedule, scheduleAtInstall, winTaskSettings } from '../../scripts/night-schedule.mjs'

// The scheduled night runs without the shell's environment (systemd --user, cron, Task
// Scheduler), so it carries this install's settings as arguments; a second install gets its own
// schedule names instead of replacing the first's; and on Linux the systemd unit leaves running
// the server and database it started, which an open MarkOS window may be using.
const base = { node: '/usr/bin/node', self: '/home/a/markos/scripts/markos.mjs', log: '/home/a/.local/state/markos/logs/night-shift.log', hour: 2, defaultSupport: '/home/a/.local/share/markos' }

describe('the night schedule', () => {
  it('Mac (launchd): a default install keeps the usual label and carries nothing', () => {
    const s = nightSchedule({ ...base, support: '/home/a/.local/share/markos', env: {} })
    expect(s.launchdLabel).toBe('local.markos.night-shift')
    expect(s.launchdEnv).toEqual({})
  })

  it('Mac (launchd): a second install carries its folder and ports under its own label', () => {
    const s = nightSchedule({ ...base, support: '/home/a/markos2', env: { MARKOS_HOME: '/home/a/markos2', MARKOS_PORT: '3002', PATH: '/x' } })
    expect(s.launchdLabel).toMatch(/^local\.markos\.night-shift-[0-9a-f]{8}$/)
    expect(s.launchdLabel.slice(-8)).toBe(s.unit.slice(-8))
    expect(s.launchdEnv).toEqual({ MARKOS_HOME: '/home/a/markos2', MARKOS_PORT: '3002' })
  })

  it('a default install: the usual names, nothing extra to carry, KillMode=process', () => {
    const s = nightSchedule({ ...base, support: '/home/a/.local/share/markos', env: {} })
    expect(s.unit).toBe('markos-night')
    expect(s.task).toBe('MarkOS Night Shift')
    expect(s.cronTag).toBe('# markos-night-shift')
    expect(s.command).toBe('"/usr/bin/node" "/home/a/markos/scripts/markos.mjs" night')
    expect(s.service).toMatch(/^KillMode=process$/m)
    expect(s.service).toMatch(/^Type=oneshot$/m)
  })

  it('a second install carries its folder and ports, under its own names', () => {
    const s = nightSchedule({ ...base, support: '/home/a/markos2', env: { MARKOS_HOME: '/home/a/markos2', MARKOS_PORT: '3002', MARKOS_PG_PORT: '55322', MARKOS_REST_PORT: '55321' } })
    expect(s.command).toContain('--set "MARKOS_HOME=/home/a/markos2"')
    expect(s.command).toContain('--set "MARKOS_PORT=3002"')
    expect(s.command).toContain('--set "MARKOS_PG_PORT=55322"')
    expect(s.unit).toMatch(/^markos-night-[0-9a-f]{8}$/)
    expect(s.task).toMatch(/^MarkOS Night Shift [0-9a-f]{8}$/)
    expect(s.cronTag).toMatch(/^# markos-night-shift-[0-9a-f]{8}$/)
    expect(s.service).toContain(`ExecStart=${s.command}`)
    expect(s.cronLine).toContain(s.command)
  })

  it('XDG_DATA_HOME set only in a shell profile: the folder is carried, the names stay', () => {
    const s = nightSchedule({ ...base, support: '/data/markos', env: { XDG_DATA_HOME: '/data' } })
    expect(s.command).toContain('--set "MARKOS_HOME=/data/markos"')
    expect(s.unit).toBe('markos-night')
  })

  it('scheduling one install never removes another install’s cron line', () => {
    const second = nightSchedule({ ...base, support: '/home/a/markos2', env: { MARKOS_HOME: '/home/a/markos2' } })
    expect(isOurCronLine(second.cronLine, '# markos-night-shift')).toBe(false)
    expect(isOurCronLine(second.cronLine, second.cronTag)).toBe(true)
  })

  it('a scheduled run applies the settings it carries, and only known ones', () => {
    const env: Record<string, string | undefined> = {}
    const rest = applySettings(['night', '--set', 'MARKOS_HOME=/home/a/markos2', '--set', 'MARKOS_PORT=3002', '--set', 'PATH=/evil'], env)
    expect(rest).toEqual(['night'])
    expect(env).toEqual({ MARKOS_HOME: '/home/a/markos2', MARKOS_PORT: '3002' })
  })

  it('markos.mjs schedules with it and applies the settings before working out its folders', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../scripts/markos.mjs'), 'utf8').replace(/\r\n/g, '\n')
    expect(src).toMatch(/nightSchedule\(/)
    expect(src.indexOf('applySettings(')).toBeGreaterThan(-1)
    expect(src.indexOf('applySettings(')).toBeLessThan(src.indexOf('const SUPPORT = supportDir()'))
  })
})

describe('scheduling at install', () => {
  it('schedules on a person’s computer, skips on CI, and MARKOS_FORCE_SCHEDULE turns it on for CI', () => {
    expect(scheduleAtInstall({})).toBe(true)
    expect(scheduleAtInstall({ CI: 'true' })).toBe(false)
    expect(scheduleAtInstall({ CI: 'true', MARKOS_FORCE_SCHEDULE: '1' })).toBe(true)
  })

  it('MARKOS_NO_SCHEDULE always wins, even over MARKOS_FORCE_SCHEDULE', () => {
    expect(scheduleAtInstall({ MARKOS_NO_SCHEDULE: '1' })).toBe(false)
    expect(scheduleAtInstall({ MARKOS_NO_SCHEDULE: '1', MARKOS_FORCE_SCHEDULE: '1' })).toBe(false)
    expect(scheduleAtInstall({ CI: 'true', MARKOS_NO_SCHEDULE: '1', MARKOS_FORCE_SCHEDULE: '1' })).toBe(false)
  })

  it('markos.mjs install and the Mac installer both use that rule', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../scripts/markos.mjs'), 'utf8').replace(/\r\n/g, '\n')
    expect(src).toMatch(/scheduleAtInstall\(process\.env\)/)
    expect(src).not.toMatch(/process\.env\.CI \|\| process\.env\.MARKOS_NO_SCHEDULE/)
    const mac = fs.readFileSync(path.join(__dirname, '../../scripts/install-mac.sh'), 'utf8').replace(/\r\n/g, '\n')
    expect(mac).toContain('[ -z "$MARKOS_NO_SCHEDULE" ] && { [ -z "$CI" ] || [ -n "$MARKOS_FORCE_SCHEDULE" ]; }')
  })

  it('Windows: the task starts at the next hh:00, so an afternoon install never runs a night at once', () => {
    const ps = winTaskSettings("MarkOS Night Shift 1a2b3c4d", 2)
    expect(ps).toContain("Get-ScheduledTask -TaskName 'MarkOS Night Shift 1a2b3c4d'")
    expect(ps).toContain('$n = (Get-Date).Date.AddHours(2); if ($n -le (Get-Date)) { $n = $n.AddDays(1) }')
    // Before StartWhenAvailable, in one Set-ScheduledTask: today's past slot is never "missed".
    expect(ps.indexOf("StartBoundary = $n.ToString('s')")).toBeLessThan(ps.indexOf('StartWhenAvailable = $true'))
    expect(ps.indexOf('StartWhenAvailable')).toBeLessThan(ps.indexOf('Set-ScheduledTask'))
    expect(winTaskSettings("it's", 2)).toContain("'it''s'")
    const src = fs.readFileSync(path.join(__dirname, '../../scripts/markos.mjs'), 'utf8').replace(/\r\n/g, '\n')
    expect(src).toMatch(/winTaskSettings\(name, NIGHT_HOUR\)/)
    expect(src).not.toMatch(/StartWhenAvailable = \$true/)
  })
})

describe('a second Mac install (MARKOS_HOME, MARKOS_PORT) keeps to its own', () => {
  const read = (f: string) => fs.readFileSync(path.join(__dirname, '../../scripts', f), 'utf8').replace(/\r\n/g, '\n')
  it('its night shift talks to its own port, and logs in its own folder', () => {
    const lib = read('lib-start.sh')
    expect(lib).toContain('PORT="${MARKOS_PORT:-3001}"')
    expect(lib).toContain('URL="http://localhost:$PORT"')
    expect(lib).toContain('start -p "$PORT"')
    // 3001 only as the default.
    expect(lib.split(/\r?\n/).filter((l) => l.includes('3001') && !l.trimStart().startsWith('#'))).toEqual(['PORT="${MARKOS_PORT:-3001}"', "case \"$PORT\" in *[!0-9]*|'') PORT=3001 ;; esac"])
    expect(lib).toContain('pgrep -f "user-data-dir=$SUPPORT/Chrome"')
    expect(read('night-shift.sh')).toContain('LOG="${MARKOS_HOME:+$MARKOS_HOME/logs}"')
    const job = read('install-night-shift.sh')
    expect(job).toContain('LOGDIR="${MARKOS_HOME:+$MARKOS_HOME/logs}"')
    expect(job).not.toContain('<string>$HOME/Library/Logs/MarkOS')
  })

  it("its backups stay in its own folder, not the usual install's iCloud folder", async () => {
    // Since Slice 4a-1 the rule lives in scripts/paths.mjs backupDirFor, which markos.mjs calls.
    const src = read('markos.mjs')
    const body = src.slice(src.indexOf('async function backupDir()'), src.indexOf('async function backup()'))
    expect(body).toMatch(/backupDirFor\(\{/)
    const { backupDirFor } = await import('../../scripts/paths.mjs')
    const mac = { platform: 'darwin', home: '/Users/me', icloudExists: true, support: '/second/home' }
    expect(backupDirFor({ ...mac, env: { MARKOS_HOME: '/second/home' } }).where).toBe('here')
    expect(backupDirFor({ ...mac, env: {} }).where).toBe('icloud')
  })
})

describe('the hourly post check (Slice 4b-3, F6)', () => {
  const o = { node: base.node, self: base.self, log: '/home/a/.local/state/markos/logs/post-check.log', defaultSupport: base.defaultSupport }
  it('runs markos.mjs publish every hour from 07:00 to 23:00, on each scheduler, with names of its own', () => {
    const p = postSchedule({ ...o, support: base.defaultSupport, env: {} })
    expect(p.command).toBe(`"${base.node}" "${base.self}" publish`)
    expect(POST_HOURS).toEqual([7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23])
    // launchd: an array of hours.
    expect(p.launchdLabel).toBe('local.markos.posts')
    expect(p.launchdHours).toEqual(POST_HOURS)
    // systemd: 07..23 on the hour, with no Persistent (a missed hour isn't replayed).
    expect(p.timer).toContain('OnCalendar=*-*-* 07..23:00:00')
    expect(p.timer).not.toContain('Persistent')
    expect(p.service).toContain('KillMode=process')
    expect(p.unit).toBe('markos-posts')
    // Task Scheduler: daily from 07:00, every 60 minutes, long enough that 23:00 is the last run.
    expect(p.schtasksArgs).toEqual(['/Create', '/F', '/SC', 'DAILY', '/ST', '07:00', '/RI', '60', '/DU', '16:05'])
    expect(p.task).toBe('MarkOS Post Check')
    // cron: 0 7-23.
    expect(p.cronLine.startsWith(`0 7-23 * * * "${base.node}" "${base.self}" publish >> "${o.log}" 2>&1 # markos-posts`)).toBe(true)
    expect(isOurCronLine(p.cronLine, p.cronTag)).toBe(true)
    // Never the night's names: removing one never removes the other.
    const n = nightSchedule({ ...base, support: base.defaultSupport, env: {} })
    expect([p.unit, p.task, p.launchdLabel, p.cronTag]).not.toContain(n.unit)
    expect(isOurCronLine(n.cronLine, p.cronTag)).toBe(false)
    expect(isOurCronLine(p.cronLine, n.cronTag)).toBe(false)
  })

  it('a second install carries its folder and ports, under the same suffix as its night shift', () => {
    const env = { MARKOS_HOME: '/home/a/markos2', MARKOS_PORT: '3002' }
    const p = postSchedule({ ...o, support: '/home/a/markos2', env })
    const n = nightSchedule({ ...base, support: '/home/a/markos2', env })
    expect(p.command).toBe(`"${base.node}" "${base.self}" publish --set "MARKOS_HOME=/home/a/markos2" --set "MARKOS_PORT=3002"`)
    expect(p.unit.slice(-8)).toBe(n.unit.slice(-8))
    expect(p.launchdLabel).toMatch(/^local\.markos\.posts-[0-9a-f]{8}$/)
    expect(p.launchdEnv).toEqual(env)
  })

  it('install, night-shift remove, uninstall and the CI check all handle both entries', () => {
    const src = (f: string) => fs.readFileSync(path.join(__dirname, '..', '..', 'scripts', f), 'utf8').replace(/\r\n/g, '\n')
    expect(src('markos.mjs')).toMatch(/function scheduleNight\(action\) \{\n  const r = scheduleNightEntry\(action\)[\s\S]*schedulePosts\(action\)/)
    expect(src('uninstall.mjs')).toMatch(/name: 'hourly post check', s: postSchedule\(/)
    expect(src('check-night-schedule.mjs')).toMatch(/if \(!postJobExists\(\)\) fail/)
    expect(src('install-night-shift.sh')).toMatch(/MARKOS_SCHEDULE_KIND:-night/)
  })
})
