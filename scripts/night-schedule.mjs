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
export function nightSchedule(o) {
  const support = o.support
  const carried = {}
  if (support !== o.defaultSupport) carried.MARKOS_HOME = support
  for (const k of CARRIED.slice(1)) if (o.env[k]) carried[k] = o.env[k]
  const suffix = o.env.MARKOS_HOME && support !== o.defaultSupport
    ? crypto.createHash('sha1').update(support).digest('hex').slice(0, 8) : ''
  const command = [o.node, o.self].map((a) => `"${a}"`).join(' ') + ' night' +
    Object.entries(carried).map(([k, v]) => ` --set "${k}=${v}"`).join('')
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
