// What the nightly schedule runs and what it is called, on Linux (systemd or cron), Windows
// (Task Scheduler) and Mac (launchd). markos.mjs writes it; this file only works it out, so tests can check it.
//
// - The scheduler starts the night without the shell's environment, so the settings this install
//   runs with (its folder, its ports) go along as arguments: --set NAME=value.
// - A second install (MARKOS_HOME) gets its own unit, task and cron tag, so scheduling it doesn't
//   replace the first install's schedule.
// - The systemd unit is KillMode=process: when the night ends, systemd stops only the night's own
//   process, not the server and database it started, which an open MarkOS window may be using.
import crypto from 'node:crypto'

/** The settings a scheduled run may carry. Nothing else is accepted from its arguments. */
export const CARRIED = ['MARKOS_HOME', 'MARKOS_PORT', 'MARKOS_PG_PORT', 'MARKOS_REST_PORT']

/**
 * @param {{ node: string, self: string, log: string, hour: number, support: string,
 *   defaultSupport: string, env: Record<string, string | undefined> }} o
 *   support: this install's folder; defaultSupport: the folder with no MARKOS_HOME or
 *   XDG_DATA_HOME set (what a scheduler's bare environment would give). Both as supportDir()
 *   gives them (absolute and normalised); compared as given, so this stays pure on every system.
 */
/** The settings a scheduled run carries, and this install's suffix for its job names. */
function carriedOf(o) {
  const support = o.support
  const carried = {}
  if (support !== o.defaultSupport) carried.MARKOS_HOME = support
  for (const k of CARRIED.slice(1)) if (o.env[k]) carried[k] = o.env[k]
  const suffix = o.env.MARKOS_HOME && support !== o.defaultSupport
    ? crypto.createHash('sha1').update(support).digest('hex').slice(0, 8) : ''
  return { carried, suffix }
}

/** `"node" "markos.mjs" <cmd> --set ...`: what a scheduler runs. */
function commandFor(o, cmd, carried) {
  return [o.node, o.self].map((a) => `"${a}"`).join(' ') + ` ${cmd}` +
    Object.entries(carried).map(([k, v]) => ` --set "${k}=${v}"`).join('')
}

export function nightSchedule(o) {
  const { carried, suffix } = carriedOf(o)
  const command = commandFor(o, 'night', carried)
  const hh = String(o.hour).padStart(2, '0')
  const unit = `markos-night${suffix ? `-${suffix}` : ''}`
  const cronTag = `# markos-night-shift${suffix ? `-${suffix}` : ''}`
  return {
    command,
    unit,
    // Mac (launchd): night-shift.sh reads these from its environment; a second install gets its own label.
    launchdLabel: `local.markos.night-shift${suffix ? `-${suffix}` : ''}`,
    launchdEnv: carried,
    service: `[Unit]\nDescription=MarkOS night shift\n\n[Service]\nType=oneshot\nKillMode=process\nExecStart=${command}\nStandardOutput=append:${o.log}\nStandardError=append:${o.log}\n`,
    timer: `[Unit]\nDescription=MarkOS night shift, daily\n\n[Timer]\nOnCalendar=*-*-* ${hh}:00:00\nPersistent=true\n\n[Install]\nWantedBy=timers.target\n`,
    task: `MarkOS Night Shift${suffix ? ` ${suffix}` : ''}`,
    cronTag,
    cronLine: `0 ${o.hour} * * * ${command} >> "${o.log}" 2>&1 ${cronTag}`,
  }
}

/** The hours the post check runs (Slice 4b-3, F6): every hour from 07:00 to 23:00, local time. */
export const POST_HOURS = Array.from({ length: 17 }, (_, i) => 7 + i)

/**
 * The second entry (Slice 4b-3, F6): the hourly post check, `markos.mjs publish`, 07:00 to 23:00.
 * It starts nothing when no post is due within the hour (scripts/publish-wake.mjs), and never an
 * AI call. A missed hour isn't replayed: the next hour's check covers it.
 * Same inputs as nightSchedule (hour is not used).
 * @param {{ node: string, self: string, log: string, support: string, defaultSupport: string,
 *   env: Record<string, string | undefined> }} o
 */
export function postSchedule(o) {
  const { carried, suffix } = carriedOf(o)
  const command = commandFor(o, 'publish', carried)
  const unit = `markos-posts${suffix ? `-${suffix}` : ''}`
  const cronTag = `# markos-posts${suffix ? `-${suffix}` : ''}`
  return {
    command,
    unit,
    launchdLabel: `local.markos.posts${suffix ? `-${suffix}` : ''}`,
    launchdEnv: carried,
    launchdHours: POST_HOURS,
    service: `[Unit]\nDescription=MarkOS post check\n\n[Service]\nType=oneshot\nKillMode=process\nExecStart=${command}\nStandardOutput=append:${o.log}\nStandardError=append:${o.log}\n`,
    // No Persistent: a missed hour isn't replayed when the computer wakes.
    timer: `[Unit]\nDescription=MarkOS post check, hourly 07:00-23:00\n\n[Timer]\nOnCalendar=*-*-* 07..23:00:00\n\n[Install]\nWantedBy=timers.target\n`,
    task: `MarkOS Post Check${suffix ? ` ${suffix}` : ''}`,
    // Task Scheduler: daily at 07:00, repeating every 60 minutes for 16 hours and 5 minutes, so 23:00 is the last.
    schtasksArgs: ['/Create', '/F', '/SC', 'DAILY', '/ST', '07:00', '/RI', '60', '/DU', '16:05'],
    cronTag,
    cronLine: `0 7-23 * * * ${command} >> "${o.log}" 2>&1 ${cronTag}`,
  }
}

/**
 * The PowerShell that finishes the Windows task schtasks made: run a missed night when the
 * computer is next on, on battery too, and start from the next hh:00. schtasks /SC DAILY with no
 * /SD starts today; once today's hh:00 has passed, StartWhenAvailable would count it as missed
 * and run a night minutes after install. (schtasks /SD takes a date in the computer's own
 * format, so the start is set here, in the locale-free 's' format.)
 * @param {string} name @param {number} hour
 */
export function winTaskSettings(name, hour) {
  const q = name.replace(/'/g, "''")
  return `$t = Get-ScheduledTask -TaskName '${q}'; ` +
    `$n = (Get-Date).Date.AddHours(${Number(hour)}); if ($n -le (Get-Date)) { $n = $n.AddDays(1) }; ` +
    `$t.Triggers[0].StartBoundary = $n.ToString('s'); ` +
    '$t.Settings.StartWhenAvailable = $true; $t.Settings.DisallowStartIfOnBatteries = $false; $t.Settings.StopIfGoingOnBatteries = $false; ' +
    'Set-ScheduledTask -InputObject $t | Out-Null'
}

/**
 * Whether install schedules the night shift. MARKOS_NO_SCHEDULE always wins. On CI it is off,
 * unless MARKOS_FORCE_SCHEDULE=1 asks for it (the CI check that scheduling at install works,
 * scripts/check-night-schedule.mjs, which uses a throwaway MARKOS_HOME and its own job name).
 * @param {Record<string, string | undefined>} env
 */
export function scheduleAtInstall(env) {
  if (env.MARKOS_NO_SCHEDULE) return false
  if (env.CI && !env.MARKOS_FORCE_SCHEDULE) return false
  return true
}

/**
 * Whether a crontab line is the one with this exact tag (not another install's longer tag).
 * @param {string} line @param {string} tag
 */
export function isOurCronLine(line, tag) {
  return line.trimEnd().endsWith(tag)
}

/**
 * Applies the --set NAME=value settings a scheduled run carries (only CARRIED names) to `env`,
 * and returns the other arguments.
 * @param {string[]} args
 * @param {Record<string, string | undefined>} [env]
 * @returns {string[]}
 */
export function applySettings(args, env = process.env) {
  const rest = []
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--set' && i + 1 < args.length) {
      const [k, ...v] = args[++i].split('=')
      if (CARRIED.includes(k) && v.length) env[k] = v.join('=')
      continue
    }
    rest.push(args[i])
  }
  return rest
}
