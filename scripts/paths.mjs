// Where MarkOS keeps its files on each system. lib/utils/app-dirs.ts mirrors this for the
// app; tests/engine/app-dirs.test.ts checks the two agree.
//
//   macOS    ~/Library/Application Support/MarkOS     logs: ~/Library/Logs/MarkOS
//   Linux    ~/.local/share/markos ($XDG_DATA_HOME)    logs: ~/.local/state/markos/logs
//   Windows  %LOCALAPPDATA%\MarkOS                     logs: %LOCALAPPDATA%\MarkOS\logs
//
// MARKOS_HOME moves everything (tests, CI, a second install).
import os from 'node:os'
import path from 'node:path'

/** @param {Record<string, string | undefined>} [env] @param {string} [platform] @param {string} [home] */
export function supportDir(env = process.env, platform = process.platform, home = os.homedir()) {
  if (env.MARKOS_HOME) return path.resolve(env.MARKOS_HOME)
  if (platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'MarkOS')
  if (platform === 'win32') return path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'MarkOS')
  return path.join(env.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'markos')
}

/** @param {Record<string, string | undefined>} [env] @param {string} [platform] @param {string} [home] */
export function logDir(env = process.env, platform = process.platform, home = os.homedir()) {
  if (env.MARKOS_HOME) return path.join(path.resolve(env.MARKOS_HOME), 'logs')
  if (platform === 'darwin') return path.join(home, 'Library', 'Logs', 'MarkOS')
  if (platform === 'win32') return path.join(supportDir(env, platform, home), 'logs')
  return path.join(env.XDG_STATE_HOME || path.join(home, '.local', 'state'), 'markos', 'logs')
}

export const osName = (platform = process.platform) =>
  ({ darwin: 'Mac', win32: 'Windows', linux: 'Linux' })[platform] ?? platform

// Where the nightly backup goes (Slice 4a-1, F7). lib/utils/app-dirs.ts backupPlaceFor mirrors
// this for Settings; tests/utils/backup-dir.test.ts checks the two agree.
//   MARKOS_BACKUP_DIR                 that folder
//   a Mac with iCloud Drive           iCloud Drive/MarkOS Backups, so backups survive the computer,
//                                     unless Keep everything on this computer is on, or this is a
//                                     second install or a test (MARKOS_HOME)
//   otherwise                         <support folder>/backups
// Keep everything on this computer is read from ai-policy.json (the founder's choice, else what
// the server last worked out from the models) or MARKOS_KEEP_LOCAL=1. The scripts never import lib/.

/** @param {unknown} policy @param {Record<string, string | undefined>} [env] */
export function keepLocalFrom(policy, env = process.env) {
  if (env.MARKOS_KEEP_LOCAL?.trim() === '1') return true
  const p = policy && typeof policy === 'object' ? /** @type {{ keepLocal?: unknown, derivedKeepLocal?: unknown }} */ (policy) : {}
  if (typeof p.keepLocal === 'boolean') return p.keepLocal
  return p.derivedKeepLocal === true
}

/**
 * @param {{ env?: Record<string, string | undefined>, support: string, policy?: unknown, platform?: string, home?: string, icloudExists?: boolean }} o
 * @returns {{ folder: string, where: 'custom' | 'icloud' | 'here' }}
 */
export function backupDirFor({ env = process.env, support, policy = {}, platform = process.platform, home = os.homedir(), icloudExists = false }) {
  const p = platform === 'win32' ? path.win32 : path.posix
  if (env.MARKOS_BACKUP_DIR) return { folder: env.MARKOS_BACKUP_DIR, where: 'custom' }
  if (platform === 'darwin' && !env.MARKOS_HOME && icloudExists && !keepLocalFrom(policy, env)) {
    return { folder: p.join(home, 'Library', 'Mobile Documents', 'com~apple~CloudDocs', 'MarkOS Backups'), where: 'icloud' }
  }
  return { folder: p.join(support, 'backups'), where: 'here' }
}

/**
 * ai-policy.json in the support folder; empty when missing. When it is there but can't be read,
 * Keep everything on this computer reads as on (fails closed, like lib/company/privacy.ts), so a
 * broken file never sends a backup to iCloud Drive. @param {string} support
 */
export async function readAiPolicy(support) {
  const fs = await import('node:fs')
  const file = path.join(support, 'ai-policy.json')
  // Only a missing file is empty. One that can't be read (a permission error included) or parsed
  // reads as the switch on, as lib/company/privacy.ts reads it: no iCloud Drive (round 2).
  let text
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch (err) {
    return err && err.code === 'ENOENT' ? {} : { keepLocal: true }
  }
  try {
    const raw = JSON.parse(text)
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : { keepLocal: true }
  } catch {
    return { keepLocal: true }
  }
}
