// What uninstall asks the system about running processes, on Mac, Windows and Linux.
// markos.mjs hands these to uninstall.mjs; tests run them against real child processes.
//
// - cwdOf: a process's working folder. Next.js renames its server process ("next-server (vX)"),
//   which replaces the command line ps shows on Mac and Linux, so a server is told apart by
//   the folder it runs in (markos.mjs and lib-start.sh both start it in the code folder).
// - programsUnder: running programs whose executable lies in a folder (the database programs
//   in runtime/, which a test database or a second install can be using).
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const real = (p) => { try { return fs.realpathSync(p) } catch { return p } }

/**
 * @param {number} pid
 * @param {string} [platform]
 * @returns {string | null} the folder, or null when it can't be read (Windows: not needed, its
 *   command line keeps the real arguments)
 */
export function cwdOf(pid, platform = process.platform) {
  if (platform === 'linux') {
    try { return fs.readlinkSync(`/proc/${pid}/cwd`) } catch { return null }
  }
  if (platform === 'darwin') {
    const r = spawnSync('lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn'], { encoding: 'utf8' })
    const line = (r.stdout ?? '').split('\n').find((l) => l.startsWith('n'))
    return r.status === 0 && line ? line.slice(1) : null
  }
  return null
}

/**
 * @param {string} dir
 * @param {string} [platform]
 * @returns {string[]} "process <pid> (<executable>)" for each program running from inside dir
 */
export function programsUnder(dir, platform = process.platform) {
  if (!fs.existsSync(dir)) return []
  const win = platform === 'win32'
  const norm = (p) => (win ? real(p).toLowerCase() : real(p))
  const root = norm(dir)
  const under = (exe) => {
    const r = path.relative(root, norm(exe))
    return r !== '' && !r.startsWith('..') && !path.isAbsolute(r)
  }
  const found = []
  if (platform === 'linux') {
    let pids = []
    try { pids = fs.readdirSync('/proc').filter((d) => /^\d+$/.test(d)) } catch { return [] }
    for (const pid of pids) {
      let exe
      try { exe = fs.readlinkSync(`/proc/${pid}/exe`) } catch { continue } // another user's, or gone
      exe = exe.replace(/ \(deleted\)$/, '')
      if (under(exe)) found.push(`process ${pid} (${exe})`)
    }
    return found
  }
  if (win) {
    const r = spawnSync('powershell', ['-NoProfile', '-Command',
      'Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath } | ForEach-Object { "$($_.ProcessId)`t$($_.ExecutablePath)" }'],
    { encoding: 'utf8', windowsHide: true })
    for (const line of (r.stdout ?? '').split(/\r?\n/)) {
      const [pid, exe] = line.split('\t')
      if (pid && exe && under(exe.trim())) found.push(`process ${pid.trim()} (${exe.trim()})`)
    }
    return found
  }
  // Mac: comm is the executable's path as started (a database's main process keeps it).
  const r = spawnSync('ps', ['-axo', 'pid=,comm='], { encoding: 'utf8' })
  for (const line of (r.stdout ?? '').split('\n')) {
    const m = /^\s*(\d+)\s+(\/.*)$/.exec(line)
    if (m && under(m[2].trim())) found.push(`process ${m[1]} (${m[2].trim()})`)
  }
  return found
}
