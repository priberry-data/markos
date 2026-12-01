import { describe, expect, it } from 'vitest'
import { join } from 'node:path'
import { backupDirFor, keepLocalFrom } from '../../scripts/paths.mjs'
import { backupPlace } from '@/lib/ui/settings-view'

// Where the nightly backup goes (Slice 4a-1, F7): with Keep everything on this computer on, a Mac
// keeps it in the MarkOS folder, never iCloud Drive. The start script and Settings agree.
const home = '/Users/me'
const support = '/Users/me/Library/Application Support/MarkOS'
const icloud = '/Users/me/Library/Mobile Documents/com~apple~CloudDocs/MarkOS Backups'

describe('backupDirFor', () => {
  it('a Mac with iCloud Drive and the switch off: iCloud Drive', () => {
    expect(backupDirFor({ env: {}, support, policy: {}, platform: 'darwin', home, icloudExists: true })).toEqual({ folder: icloud, where: 'icloud' })
  })

  it('the switch on (chosen, worked out from the models, or forced): the MarkOS folder', () => {
    for (const [policy, env] of [[{ keepLocal: true }, {}], [{ derivedKeepLocal: true }, {}], [{}, { MARKOS_KEEP_LOCAL: '1' }]] as const) {
      expect(backupDirFor({ env, support, policy, platform: 'darwin', home, icloudExists: true })).toEqual({ folder: `${support}/backups`, where: 'here' })
    }
    // The founder's own "off" wins over what the models say.
    expect(backupDirFor({ env: {}, support, policy: { keepLocal: false, derivedKeepLocal: true }, platform: 'darwin', home, icloudExists: true }).where).toBe('icloud')
  })

  it('a second install or a test (MARKOS_HOME): its own folder', () => {
    expect(backupDirFor({ env: { MARKOS_HOME: '/tmp/m' }, support: '/tmp/m', policy: {}, platform: 'darwin', home, icloudExists: true })).toEqual({ folder: '/tmp/m/backups', where: 'here' })
  })

  it('MARKOS_BACKUP_DIR is used as it is', () => {
    expect(backupDirFor({ env: { MARKOS_BACKUP_DIR: '/b' }, support, policy: { keepLocal: true }, platform: 'darwin', home, icloudExists: true })).toEqual({ folder: '/b', where: 'custom' })
  })

  it('Windows and Linux never use iCloud Drive, and Windows paths keep their separators', () => {
    expect(backupDirFor({ env: {}, support: 'C:\\Users\\me\\AppData\\Local\\MarkOS', policy: {}, platform: 'win32', home: 'C:\\Users\\me', icloudExists: true }))
      .toEqual({ folder: 'C:\\Users\\me\\AppData\\Local\\MarkOS\\backups', where: 'here' })
    expect(backupDirFor({ env: {}, support: '/home/me/.local/share/markos', policy: {}, platform: 'linux', home: '/home/me', icloudExists: true }).where).toBe('here')
  })

  it('keepLocalFrom reads a broken file as off, never as on', () => {
    const none = {} as NodeJS.ProcessEnv
    expect(keepLocalFrom(null, none)).toBe(false)
    expect(keepLocalFrom('x', none)).toBe(false)
    expect(keepLocalFrom({ keepLocal: 'yes' }, none)).toBe(false)
  })

  it('Settings says the same as the start script', () => {
    const exists = () => true
    expect(backupPlace({}, 'darwin', home, exists, false).where).toBe('icloud')
    expect(backupPlace({}, 'darwin', home, exists, true)).toEqual({ folder: join(home, 'Library', 'Application Support', 'MarkOS', 'backups'), where: 'here' })
  })
})
