import fs from 'node:fs'
import path from 'node:path'
import { forgetWslTools, setWslForTests } from '@/lib/engineer/wsl'
import { readSource } from '../source'
import { fakeToken, signInRecord } from './sign-in'

// Slice 7b-4: sets up the stand-in wsl.exe (tests/stubs/fake-wsl.mjs) in a test's own folder and
// sends the AI Engineer's commands through it, on any OS. It checks MarkOS's process handling only:
// the stand-in has no Linux, no bubblewrap and no sandbox (its own header says so).

const STUB = path.resolve(__dirname, '../stubs/fake-wsl.mjs')
const CLAUDE_STUB = path.resolve(__dirname, '../stubs/fake-claude-engineer.mjs')

export interface FakeWslConfig {
  root: string
  distros: Array<{ name: string; state?: string; version: number; default?: boolean }>
  bom?: boolean
  home: string
  tools: Record<string, string | null>
  claude: string
  claudeVersion?: string
  claudeAuth?: Record<string, unknown>
  dfAvailableKb?: number
  probe?: { exec: string }
  log: string
  /** Review 7b-4: prefixes `stat -f` calls a Windows drive (B1); printf drops empty arguments (S10); the removal script fails (S7); the managed-settings read fails (S4). */
  windowsFs?: string[]
  argvDrop?: boolean
  removeFails?: boolean
  managedFails?: boolean
}

export interface FakeWsl {
  /** The stand-in's folder (its copy of fake-wsl.mjs, its config, and the stand-in Claude). */
  bin: string
  /** The host folder that stands in for the distro's "/". */
  root: string
  /** The distro's Linux home, and its place on this side. */
  home: string
  hostHome: string
  /** The Engineer's folder inside the distro, as MarkOS holds it (MARKOS_ENGINEER_HOME). */
  engineerHome: string
  /** Review 7b sign-in: the distro's FAKE Claude Code sign-in file (on this side), and its token. */
  signInFile: string
  token: string
  config: (patch: Partial<FakeWslConfig>) => void
  /** Every call the stand-in got, one object per line of its log. */
  calls: () => Array<Record<string, unknown>>
  restore: () => void
}

/** The host folder standing in for the distro's "/", by its real (long) name. */
export function distroRoot(tmp: string): string {
  return fs.realpathSync.native(path.join(tmp, 'distro root'))
}

/** The stand-in, configured, with the Engineer sent through it (until restore()). */
export function fakeWsl(tmp: string, o: { distro?: string; engineerHome?: boolean } = {}): FakeWsl {
  const bin = path.join(tmp, 'wsl bin')
  const home = '/home/tester'
  fs.mkdirSync(bin, { recursive: true })
  fs.mkdirSync(path.join(tmp, 'distro root', 'home', 'tester'), { recursive: true })
  // The distro's root by its one real name (CI's windows-latest, 13 Dec: its temp folder is the 8.3
  // short name C:\Users\RUNNER~1\…, which MarkOS's realPath expands to C:\Users\runneradmin\…; a
  // Mac's /var/folders is /private/var/folders). Under another name for the same folder, every path
  // MarkOS holds in the distro fell outside it and mapped to /mnt/c/… (the Windows side, refused by
  // review 7b-4's B1). So the distro's own paths are Linux paths (/home/tester/…), on every OS.
  const root = distroRoot(tmp)
  const hostHome = path.join(root, 'home', 'tester')
  fs.copyFileSync(STUB, path.join(bin, 'fake-wsl.mjs'))
  fs.copyFileSync(path.join(path.dirname(STUB), 'fake-wsl-path.mjs'), path.join(bin, 'fake-wsl-path.mjs'))
  fs.copyFileSync(CLAUDE_STUB, path.join(bin, 'fake-claude-engineer.mjs'))
  const log = path.join(tmp, 'fake-wsl.log')
  let cfg: FakeWslConfig = {
    root, home, log,
    distros: [{ name: 'Ubuntu', state: 'Running', version: 2, default: true }, { name: 'Legacy', state: 'Stopped', version: 1 }],
    tools: {
      claude: `${home}/.local/bin/claude`, git: '/usr/bin/git', bwrap: '/usr/bin/bwrap', node: '/usr/bin/node',
      bash: '/bin/bash', setsid: '/usr/bin/setsid', timeout: '/usr/bin/timeout',
    },
    claude: path.join(bin, 'fake-claude-engineer.mjs'),
  }
  const write = () => fs.writeFileSync(path.join(bin, 'fake-wsl.config.json'), JSON.stringify(cfg, null, 2))
  write()
  const saved = { bin: process.env.MARKOS_WSL_BIN, unc: process.env.MARKOS_WSL_UNC, eng: process.env.MARKOS_ENGINEER_HOME }
  process.env.MARKOS_WSL_BIN = path.join(bin, 'fake-wsl.mjs')
  process.env.MARKOS_WSL_UNC = root
  const engineerHome = path.join(hostHome, '.local', 'share', 'markos-engineer')
  // The distro's own Claude Code sign-in, FAKE, lasting 8 hours (read inside the distro only).
  const signInFile = path.join(hostHome, '.claude', '.credentials.json')
  const token = fakeToken()
  fs.mkdirSync(path.dirname(signInFile), { recursive: true })
  fs.writeFileSync(signInFile, signInRecord(token, Date.now() + 8 * 3600_000))
  if (o.engineerHome !== false) { fs.mkdirSync(engineerHome, { recursive: true }); process.env.MARKOS_ENGINEER_HOME = engineerHome }
  setWslForTests({ distro: o.distro ?? 'Ubuntu', home })
  return {
    bin, root, home, hostHome, engineerHome, signInFile, token,
    config(patch) { cfg = { ...cfg, ...patch }; write(); forgetWslTools() },
    calls() {
      if (!fs.existsSync(log)) return []
      return readSource(log).split('\n').filter(Boolean).map(l => JSON.parse(l) as Record<string, unknown>)
    },
    restore() {
      setWslForTests(null)
      for (const [k, v] of [['MARKOS_WSL_BIN', saved.bin], ['MARKOS_WSL_UNC', saved.unc], ['MARKOS_ENGINEER_HOME', saved.eng]] as const) {
        if (v === undefined) delete process.env[k]; else process.env[k] = v
      }
    },
  }
}
