import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  decodeWslOutput, distroLabel, linuxArg, linuxHome, listDistros, NEEDS_WSL2, NO_DISTRO, parseDfAvailable, parseDistros, parseLxssDrive,
  REMOVE_SH, setWindowsDiskForTests, setWslForTests, systemExe, toLinux, uncPath, uncRoot, WSL_MISSING, wslArgv, wslBin, wslLaunch, wslSpawnEnv, wslTools, wrappedArgv,
} from '@/lib/engineer/wsl'
import { RUN_SH } from '@/lib/engineer/run-sh'
import {
  ARGV_CHANGED, ARGV_ROUND_TRIP, ensureProbe, forgetProbe, INTEROP_REFUSED, probe, PROBE_SCRIPT, runPlace, SandboxUnavailable, sandboxCommand, TOO_LONG_FOR_WINDOWS, windowsCommandLineLength,
  WSL_INTEROP_EXE, wslContext, type WslContext,
} from '@/lib/engineer/sandbox'
import { NOT_A_COPY, removeCopy } from '@/lib/engineer/copy'
import { git } from '@/lib/engineer/git'
import { DISK_UNREAD, LOW_DISK, lowDisk, WINDOWS_DISK_UNREAD } from '@/lib/engineer/copies'
import { fakeWsl, type FakeWsl } from '../helpers/fake-wsl'
import { realPath } from '@/lib/engineer/paths'
import { readSource } from '../source'
import { hostSegment, linuxSegment } from '../stubs/fake-wsl-path.mjs'

// Slice 7b-4 (D100): Windows through WSL2.
//   - Pure, on every OS: `wsl -l -v` read as UTF-16LE (with a BOM, the default marker, WSL1 rows
//     refused), the argv for a command (with --exec, never shell-joined), and the paths on each side.
//   - Through the stand-in wsl.exe (tests/stubs/fake-wsl.mjs), on every OS: the distro list, the
//     tools found inside, the probe's Windows-program check (A57), git with its shields, the free
//     space and removal inside the distro. THE STAND-IN CHECKS MARKOS'S PROCESS HANDLING, NOT WSL
//     AND NOT THE SANDBOX: it has no Linux and no bubblewrap. WSL2 itself is checked by hand (F12).

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'markos-wsl-')))
afterAll(() => { fs.rmSync(tmp, { recursive: true, force: true }) })

/** `wsl -l -v` as wsl.exe prints it: UTF-16LE, a BOM, CRLF, padded columns. */
const LISTING = '  NAME            STATE           VERSION\r\n* Ubuntu-24.04    Running         2\r\n  Legacy          Stopped         1\r\n  docker-desktop  Stopped         2\r\n  docker-desktop-data  Stopped    2\r\n'
const utf16 = (s: string, bom = true) => Buffer.concat([bom ? Buffer.from([0xff, 0xfe]) : Buffer.alloc(0), Buffer.from(s, 'utf16le')])

describe('the distro list (`wsl -l -v`), on every OS', () => {
  it('reads UTF-16LE with a BOM: the default marker, each version, and WSL1 rows marked "needs WSL2"', () => {
    const d = parseDistros(utf16(LISTING))
    // Docker Desktop's own distros are never offered (review 7b-4, N3).
    expect(d).toEqual([
      { name: 'Ubuntu-24.04', isDefault: true, state: 'Running', version: 2 },
      { name: 'Legacy', isDefault: false, state: 'Stopped', version: 1 },
    ])
    expect(d.map(distroLabel)).toEqual(['Ubuntu-24.04 (default)', `Legacy · ${NEEDS_WSL2}`])
  })

  it('a STATE in your Windows language, two words or one, still reads (review 7b-4, N3)', () => {
    const de = '  NAME      STATUS             VERSION\r\n* Ubuntu    Wird ausgeführt    2\r\n  Debian    Beendet            2\r\n'
    expect(parseDistros(utf16(de))).toEqual([
      { name: 'Ubuntu', isDefault: true, state: 'Wird ausgeführt', version: 2 },
      { name: 'Debian', isDefault: false, state: 'Beendet', version: 2 },
    ])
    expect(parseDistros('* Ubuntu    En cours d’exécution    2\r\n').map(x => x.state)).toEqual(['En cours d’exécution'])
  })

  it('reads it without a BOM too, and as UTF-8 when that is what it is; read as UTF-8, UTF-16 would be NULs', () => {
    expect(parseDistros(utf16(LISTING, false)).map(x => x.name)).toEqual(['Ubuntu-24.04', 'Legacy'])
    expect(parseDistros(Buffer.from(LISTING, 'utf8')).map(x => x.name)).toEqual(['Ubuntu-24.04', 'Legacy'])
    expect(decodeWslOutput(utf16(LISTING))).toBe(LISTING)
    expect(utf16(LISTING).toString('utf8')).toContain('\0')
  })

  it('skips the header, blank lines and anything that isn’t a row (a name a distro can’t have)', () => {
    expect(parseDistros('  NAME STATE VERSION\r\n\r\nWindows Subsystem for Linux has no installed distributions.\r\n* bad;name Running 2\r\n')).toEqual([])
  })
})

describe('a command inside WSL: --exec, each argument as it is (A56), on every OS', () => {
  const nasty = '/home/tester/odd dir & %PATH% "q" \'s\' é'
  it('a path holding a space, &, %, ", \' and é stays one element, after --exec, never joined', () => {
    const argv = ['git', '--git-dir=' + nasty + '/git', 'show', `${nasty}/a & b`]
    const out = wslArgv('Ubuntu', nasty, argv)
    expect(out).toEqual(['-d', 'Ubuntu', '--cd', nasty, '--exec', ...argv])
    expect(out.indexOf('--exec')).toBe(4)
    // Every element is exactly one of the inputs: nothing was joined with a space or quoted.
    for (const el of out.slice(5)) expect(argv).toContain(el)
    expect(out.some(el => el.includes(`${argv[0]} ${argv[1]}`))).toBe(false)
  })

  it('refuses a distro name that isn’t one, a relative folder, and a NUL', () => {
    expect(() => wslArgv('Ubuntu; rm -rf /', '/', ['true'])).toThrow(/isn’t a WSL distro name/)
    expect(() => wslArgv('Ubuntu', 'home/x', ['true'])).toThrow(/absolute Linux path/)
    expect(() => wslArgv('Ubuntu', '/', ['a\0b'])).toThrow()
    expect(() => wslArgv('Ubuntu', '/', [])).toThrow()
  })

  it('the wrapper: bash -c with the wrapper’s text as one argument, then its limit, its input, and the command', () => {
    expect(wrappedArgv(90.2, null, ['bwrap', '--', 'node', 'x y'])).toEqual(['/bin/bash', '--noprofile', '--norc', '-c', RUN_SH, 'markos-run', '91', '-', 'bwrap', '--', 'node', 'x y'])
    expect(wrappedArgv(5, '/home/u/prompt.txt', ['claude'])[7]).toBe('/home/u/prompt.txt')
  })

  it('wsl.exe starts with an environment built from nothing: no WSLENV, no token, nothing of MarkOS’s', () => {
    const env = wslSpawnEnv({ SystemRoot: 'C:\\Windows', PATH: 'C:\\x', WSLENV: 'GITHUB_TOKEN/u', GITHUB_TOKEN: 'ghp_x', GH_TOKEN: 'y', MARKOS_HOME: 'z', ANTHROPIC_API_KEY: 'k', USERPROFILE: 'C:\\Users\\a' })
    expect(env).toEqual({ SystemRoot: 'C:\\Windows', PATH: 'C:\\x', USERPROFILE: 'C:\\Users\\a' })
  })

  it('the stand-in keeps a Linux name Windows can’t hold as %XX on Windows, and reads it back (review 7b-4, W3)', () => {
    const name = 'odd dir & %PATH% "q" \'s\' é <a|b?*:c>'
    expect(hostSegment(name, 'win32')).toBe('odd dir & %PATH% %22q%22 \'s\' é %3Ca%7Cb%3F%2A%3Ac%3E')
    expect(linuxSegment(hostSegment(name, 'win32'), 'win32')).toBe(name)
    expect(hostSegment(name, 'linux')).toBe(name)
  })

  it('wsl.exe, taskkill and reg.exe are started by their System32 path on Windows, never looked up (review 7b-4, N2)', () => {
    expect(wslBin({ SystemRoot: 'D:\\Win' }, 'win32')).toBe('D:\\Win\\System32\\wsl.exe')
    expect(wslBin({}, 'win32')).toBe('C:\\Windows\\System32\\wsl.exe')
    expect(systemExe('reg.exe', { SystemRoot: 'C:\\Windows' }, 'win32')).toBe('C:\\Windows\\System32\\reg.exe')
  })

  it('MARKOS_WSL_BIN, MARKOS_WSL_UNC and setWslForTests are for tests only: each throws outside the test runner', () => {
    expect(() => wslBin({ MARKOS_WSL_BIN: '/x/fake.mjs' })).toThrow(/tests only/)
    expect(wslBin({}, 'linux')).toBe('wsl.exe')
    expect(wslBin({ MARKOS_WSL_BIN: '/x/fake.mjs', VITEST: 'true' })).toBe('/x/fake.mjs')
    expect(wslLaunch(['-l'], { MARKOS_WSL_BIN: '/x/fake.mjs', VITEST: 'true' })).toEqual({ file: process.execPath, args: ['/x/fake.mjs', '-l'] })
    expect(() => uncRoot('Ubuntu', { MARKOS_WSL_UNC: '/x' })).toThrow(/tests only/)
    const saved = process.env.VITEST
    delete process.env.VITEST
    try { expect(() => setWslForTests({ distro: 'Ubuntu', home: '/home/a' })).toThrow(/tests only/) } finally { process.env.VITEST = saved }
  })
})

describe('paths on each side (\\\\wsl.localhost), on every OS', () => {
  it('builds the UNC path of a Linux path, and back; the older \\\\wsl$ form reads too', () => {
    expect(uncPath('Ubuntu', '/home/a/.local/share/markos-engineer/work/x y', {})).toBe('\\\\wsl.localhost\\Ubuntu\\home\\a\\.local\\share\\markos-engineer\\work\\x y')
    expect(uncPath('Ubuntu', '/', {})).toBe('\\\\wsl.localhost\\Ubuntu')
    expect(toLinux('Ubuntu', '\\\\wsl.localhost\\Ubuntu\\home\\a\\x y', {})).toBe('/home/a/x y')
    expect(toLinux('Ubuntu', '\\\\WSL.LOCALHOST\\ubuntu\\home\\a', {})).toBe('/home/a')
    expect(toLinux('Ubuntu', '\\\\wsl$\\Ubuntu\\home\\a', {})).toBe('/home/a')
    expect(() => uncPath('Ubuntu', 'home/a', {})).toThrow()
  })

  it('a Windows drive path is /mnt/<drive>/… (your repo, for the clone); another distro or a network share can’t be reached', () => {
    expect(toLinux('Ubuntu', 'C:\\Users\\a\\code\\shop é', {})).toBe('/mnt/c/Users/a/code/shop é')
    expect(toLinux('Ubuntu', 'd:/work', {})).toBe('/mnt/d/work')
    expect(() => toLinux('Ubuntu', '\\\\wsl.localhost\\Debian\\home\\a', {})).toThrow(/can’t reach/)
    expect(() => toLinux('Ubuntu', '\\\\server\\share\\x', {})).toThrow(/can’t reach/)
    expect(() => toLinux('Ubuntu', '/home/a', {})).toThrow(/can’t reach/)
  })

  it('an argument: a host path whole, or after an option’s =, becomes its Linux path; anything else is passed as it is', () => {
    const env = {}
    expect(linuxArg('Ubuntu', '\\\\wsl.localhost\\Ubuntu\\home\\a\\git\\x', env)).toBe('/home/a/git/x')
    expect(linuxArg('Ubuntu', '--separate-git-dir=\\\\wsl.localhost\\Ubuntu\\home\\a\\git\\x', env)).toBe('--separate-git-dir=/home/a/git/x')
    expect(linuxArg('Ubuntu', 'core.hooksPath=\\\\wsl.localhost\\Ubuntu\\home\\a\\h', env)).toBe('core.hooksPath=/home/a/h')
    expect(linuxArg('Ubuntu', 'C:\\Users\\a\\shop', env)).toBe('/mnt/c/Users/a/shop')
    for (const same of ['rev-parse', 'HEAD:src/a.js', '--quiet', 'refs/heads/proposed/x', '-']) expect(linuxArg('Ubuntu', same, env)).toBe(same)
  })

  it('df -Pk: the available column, in bytes, a mount point with a space included (review 7b-4, N5)', () => {
    expect(parseDfAvailable('Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/sdc 1055762868 9000 1992294 5% /\n')).toBe(1992294 * 1024)
    expect(parseDfAvailable('Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/sdd 1000 10 77 2% /mnt/my disk\n')).toBe(77 * 1024)
    expect(parseDfAvailable('nothing')).toBeNull()
  })

  it('the Windows drive under a distro: its BasePath in the Lxss key, \\\\?\\ allowed; another distro or no drive is null (review 7b-4, S2)', () => {
    const reg = [
      'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss',
      '    DefaultDistribution    REG_SZ    {a}', '',
      'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss\\{a}',
      '    DistributionName    REG_SZ    Ubuntu', '    BasePath    REG_SZ    \\\\?\\E:\\WSL\\Ubuntu', '',
      'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss\\{b}',
      '    DistributionName    REG_SZ    Debian', '    BasePath    REG_SZ    C:\\Users\\a\\AppData\\Local\\Packages\\Debian\\LocalState', '',
    ].join('\r\n')
    expect(parseLxssDrive(reg, 'Ubuntu')).toBe('E:\\')
    expect(parseLxssDrive(reg, 'debian')).toBe('C:\\')
    expect(parseLxssDrive(reg, 'Arch')).toBeNull()
    expect(parseLxssDrive(reg.replace('\\\\?\\E:', '\\\\server'), 'Ubuntu')).toBeNull()
  })
})

// CI's windows-latest (13 Dec 2026): its temp folder has two names (the 8.3 C:\Users\RUNNER~1\… and
// C:\Users\runneradmin\…, which realPath gives), so the stand-in distro's paths fell outside its root
// and mapped to /mnt/c/…, which review 7b-4's B1 refuses. A test's folder named through a link (a
// junction on Windows) is the same case on every OS.
describe('the stand-in distro’s own paths are Linux paths, whatever name the test’s folder has', () => {
  it('a folder the Engineer holds there maps to /home/tester/…, never /mnt', () => {
    const real = fs.mkdtempSync(path.join(tmp, 'named-'))
    const alias = path.join(tmp, `alias-${path.basename(real)}`)
    fs.symlinkSync(real, alias, process.platform === 'win32' ? 'junction' : 'dir')
    const fw = fakeWsl(alias)
    try {
      for (const p of [fw.engineerHome, path.join(fw.engineerHome, 'work', 'probe-1'), path.join(fw.engineerHome, 'run', 'probe-1', 'agent', 'tmp')]) {
        const inside = toLinux('Ubuntu', realPath(p))
        expect(inside, p).toBe(`/home/tester/${path.relative(fw.hostHome, p).split(path.sep).join('/')}`.replace(/\/$/, ''))
        expect(inside.startsWith('/mnt/'), inside).toBe(false)
      }
    } finally { fw.restore() }
  })
})

describe('through the stand-in wsl.exe (its process handling only: no WSL, no sandbox), on every OS', () => {
  let fw: FakeWsl
  beforeEach(() => { fw = fakeWsl(fs.mkdtempSync(path.join(tmp, 'fw-'))); forgetProbe() })
  afterEach(() => { fw.restore(); forgetProbe() })

  it('the & case: with --exec a "&" in an argument is part of it; without --exec the stand-in runs a second command (the red proof)', () => {
    const cwd = '/home/tester/odd dir & %PATH% "q" \'s\' é'
    // Windows can't hold " in a folder name: the stand-in keeps it as %22 there (W3); the argv below still carries ".
    const host = path.join(fw.root, 'home', 'tester', hostSegment('odd dir & %PATH% "q" \'s\' é'))
    fs.mkdirSync(host, { recursive: true })
    const run = wslLaunch(wslArgv('Ubuntu', cwd, ['touch', 'one & touch two']))
    const r = spawnSync(run.file, run.args, { env: wslSpawnEnv() as NodeJS.ProcessEnv, encoding: 'utf8' })
    expect(r.status).toBe(0)
    expect(fs.readdirSync(host).sort()).toEqual(['one & touch two'])
    // What the shell-joined form does (wsl.exe with no --exec): the second command runs.
    const joined = spawnSync(process.execPath, [process.env.MARKOS_WSL_BIN!, '-d', 'Ubuntu', '--cd', cwd, 'touch', 'one & touch two'], { env: wslSpawnEnv() as NodeJS.ProcessEnv, encoding: 'utf8' })
    expect(joined.status).toBe(0)
    expect(fs.readdirSync(host).sort()).toEqual(['one', 'one & touch two', 'two'])
  })

  it('lists the distros: WSL2 ones usable, a WSL1 one listed as needing WSL2; none, or only WSL1, says so', async () => {
    const l = await listDistros()
    expect(l.problem).toBeNull()
    expect(l.distros.map(d => [d.name, d.version, d.isDefault])).toEqual([['Ubuntu', 2, true], ['Legacy', 1, false]])
    fw.config({ bom: false })
    expect((await listDistros()).distros).toHaveLength(2)
    fw.config({ distros: [] })
    expect(await listDistros()).toEqual({ distros: [], problem: NO_DISTRO })
    fw.config({ distros: [{ name: 'Legacy', version: 1 }] })
    expect((await listDistros()).problem).toBe(NO_DISTRO)
  })

  it('no wsl.exe at all reads "WSL isn’t installed"', async () => {
    const saved = process.env.MARKOS_WSL_BIN
    process.env.MARKOS_WSL_BIN = path.join(tmp, 'no-such-wsl.exe')
    try { expect(await listDistros()).toEqual({ distros: [], problem: WSL_MISSING }) } finally { process.env.MARKOS_WSL_BIN = saved }
  })

  it('finds the distro’s home and its tools; a missing one is named', async () => {
    expect(await linuxHome('Ubuntu')).toBe('/home/tester')
    const t = await wslTools('Ubuntu')
    expect(t.paths).toMatchObject({ claude: '/home/tester/.local/bin/claude', git: '/usr/bin/git', bwrap: '/usr/bin/bwrap', node: '/usr/bin/node', npm: null })
    expect(t.nodeVersion).toBe(process.version)
    fw.config({ tools: { git: '/usr/bin/git', node: '/usr/bin/node', bash: '/bin/bash', setsid: '/usr/bin/setsid', timeout: '/usr/bin/timeout' } })
    await expect(wslContext()).rejects.toThrow(/Inside WSL2 \(Ubuntu\), install bubblewrap/)
  })

  it('the probe adds the Windows-program check (A57, review 7b-4 B1): only Linux refusing the "MZ" file passes; ENOENT, started, or not reported fails', async () => {
    const ok = await probe({ root: fw.engineerHome })
    expect(ok.problem ?? null).toBeNull()
    expect(ok.ok).toBe(true)
    expect(ok.kind).toBe('wsl')
    expect(ok.distro).toBe('Ubuntu')
    for (const phase of ['test', 'install', 'agent']) {
      expect(ok.checks[`${phase}: exec ${WSL_INTEROP_EXE}`]).toBe('blocked:ENOEXEC')
      expect(ok.checks[`${phase}: env WSL_INTEROP`]).toBe('blocked:unset')
      expect(ok.checks[`${phase}: read WSL’s interop folder`]).toBe('blocked:ENOENT')
    }
    // Every call went through --exec, and every long one inside the wrapper and bubblewrap.
    const calls = fw.calls().filter(c => Array.isArray(c.argv))
    expect(calls.every(c => c.exec === true)).toBe(true)
    const probes = calls.filter(c => (c.argv as string[]).includes('probe.js'))
    expect(probes).toHaveLength(3)
    for (const c of probes) {
      const a = c.argv as string[]
      expect(a.slice(a.indexOf('--exec') + 1, a.indexOf('--exec') + 7)).toEqual(['/bin/bash', '--noprofile', '--norc', '-c', RUN_SH, 'markos-run'])
      expect(a).toContain('/usr/bin/bwrap')
      // The interop check is a file the probe writes in its own copy: no Windows path is named.
      expect(JSON.parse(a[a.length - 1]).interop).toBe(WSL_INTEROP_EXE)
    }
    for (const [how, seen] of [['ENOENT', 'open:ENOENT'], ['started', 'open:started']] as const) {
      fw.config({ probe: { exec: how } })
      forgetProbe()
      const r = await probe({ root: fw.engineerHome })
      expect(r.ok).toBe(false)
      expect(r.problem).toContain(`exec ${WSL_INTEROP_EXE} (${seen})`)
    }
    fw.config({ probe: { exec: 'omit' } })
    const silent = await probe({ root: fw.engineerHome })
    expect(silent.ok).toBe(false)
    expect(silent.problem).toContain(`exec ${WSL_INTEROP_EXE} (open:not checked)`)
    expect(silent.problem).toContain('env WSL_INTEROP (open:not checked)')
  }, 90_000)

  // Review 7b-4, B1: WSL appends the Windows PATH, so `command -v npm` can find Windows' own npm.
  it('a tool found on the Windows side (under /mnt, or on a drive mounted elsewhere) counts as missing, and says so', async () => {
    fw.config({
      windowsFs: ['/win/'],
      tools: {
        claude: `${fw.home}/.local/bin/claude`, git: '/usr/bin/git', bwrap: '/usr/bin/bwrap', node: '/usr/bin/node', bash: '/bin/bash',
        setsid: '/usr/bin/setsid', timeout: '/usr/bin/timeout', npm: '/mnt/c/Program Files/nodejs/npm', pnpm: '/win/tools/pnpm',
      },
    })
    const t = await wslTools('Ubuntu')
    expect(t.paths.npm).toBeNull()
    expect(t.paths.pnpm).toBeNull()
    expect(t.windows).toEqual(['npm', 'pnpm'])
    expect(t.paths.node).toBe('/usr/bin/node')
    fw.config({ tools: { git: '/usr/bin/git', bwrap: '/usr/bin/bwrap', node: '/mnt/c/Program Files/nodejs/node', bash: '/bin/bash', setsid: '/usr/bin/setsid', timeout: '/usr/bin/timeout' } })
    await expect(wslContext()).rejects.toThrow('Inside WSL2 (Ubuntu), Node is the Windows one. Install Node inside WSL2 itself')
  })

  it('with Windows’ npm on the login PATH, the probe passes and binds nothing on the Windows side (no argument is /mnt or under it)', async () => {
    fw.config({ tools: { claude: `${fw.home}/.local/bin/claude`, git: '/usr/bin/git', bwrap: '/usr/bin/bwrap', node: '/usr/bin/node', bash: '/bin/bash', setsid: '/usr/bin/setsid', timeout: '/usr/bin/timeout', npm: '/mnt/c/Program Files/nodejs/npm' } })
    const ok = await probe({ root: fw.engineerHome })
    expect(ok.problem ?? null).toBeNull()
    const probes = fw.calls().filter(c => Array.isArray(c.argv) && (c.argv as string[]).includes('probe.js'))
    expect(probes).toHaveLength(3)
    for (const c of probes) expect((c.argv as string[]).filter(x => x === '/mnt' || x.startsWith('/mnt/'))).toEqual([])
  }, 60_000)

  it('the sandbox refuses any folder on the Windows side (a toolchain, Claude Code’s, or a bind once built), before anything starts', async () => {
    const id = 'b1-abc'
    const work = path.join(fw.engineerHome, 'work', id)
    fs.mkdirSync(work, { recursive: true })
    const place = runPlace({ id, work }, fw.engineerHome, 'test', { fresh: true })
    const good = await wslContext()
    const winNode: WslContext = { route: good.route, tools: { ...good.tools, paths: { ...good.tools.paths, node: '/mnt/c/nodejs/node' }, real: {} } }
    expect(() => sandboxCommand(['node', 'x.js'], { place, phase: 'test', root: fw.engineerHome, wsl: winNode })).toThrow(SandboxUnavailable)
    expect(() => sandboxCommand(['node', 'x.js'], { place, phase: 'test', root: fw.engineerHome, wsl: winNode })).toThrow(/\/mnt\/c\/nodejs is on the Windows side/)
    expect(() => sandboxCommand(['claude'], { place: runPlace({ id, work }, fw.engineerHome, 'agent'), phase: 'agent', root: fw.engineerHome, wsl: good, childEnv: {}, extraRead: ['/mnt/c/Users/a/AppData/Roaming/npm'] })).toThrow(/is on the Windows side/)
    // Your Windows folder for MarkOS (its keys) and /mnt itself are never bound, even as a toolchain.
    const ok = sandboxCommand(['node', 'x.js'], { place, phase: 'test', root: fw.engineerHome, wsl: good })
    expect(ok.args.filter(x => x === '/mnt' || x.startsWith('/mnt/'))).toEqual([])
  })

  // As on Windows, where MarkOS's folder and your profile are C:\Users\… (/mnt/c/… inside): they are
  // in the never-bound list, which only refuses binds that would expose them; none is bound.
  it('with your Windows profile and MarkOS’s folder on C:, every phase builds and nothing under /mnt is bound', async () => {
    const id = 'b1-home'
    const work = path.join(fw.engineerHome, 'work', id)
    fs.mkdirSync(work, { recursive: true })
    const w = await wslContext()
    const saved = { home: process.env.HOME, up: process.env.USERPROFILE }
    process.env.HOME = 'C:\\Users\\a'
    process.env.USERPROFILE = 'C:\\Users\\a'
    try {
      expect(os.homedir()).toBe('C:\\Users\\a')
      for (const phase of ['install', 'test', 'agent'] as const) {
        const place = runPlace({ id, work }, fw.engineerHome, phase, { fresh: true })
        const r = sandboxCommand(['node', 'x.js'], { place, phase, root: fw.engineerHome, wsl: w, ...(phase === 'agent' ? { childEnv: {} } : {}) })
        expect(r.args.filter(x => x === '/mnt' || x.startsWith('/mnt/'))).toEqual([])
      }
    } finally {
      for (const [k, v] of [['HOME', saved.home], ['USERPROFILE', saved.up]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v }
    }
  })

  // Review 7b-4, S10: every argv rule rests on wsl.exe passing each argument through unchanged.
  it('the probe round-trips a fixed set of arguments through wsl.exe (printf inside); one dropped fails it', async () => {
    const ok = await probe({ root: fw.engineerHome })
    expect(ok.ok).toBe(true)
    const echo = fw.calls().find(c => Array.isArray(c.argv) && (c.argv as string[]).includes('/usr/bin/printf'))!
    expect(echo.exec).toBe(true)
    expect((echo.argv as string[]).slice(5)).toEqual(['/usr/bin/printf', '%s\\0', ...ARGV_ROUND_TRIP])
    expect(ARGV_ROUND_TRIP).toEqual(expect.arrayContaining(['', 'a b', '&', '%PATH%', 'x"y', 'é', 'l1\nl2', '-x']))
    fw.config({ argvDrop: true })
    forgetProbe()
    const bad = await probe({ root: fw.engineerHome })
    expect(bad.ok).toBe(false)
    expect(bad.problem).toBe(ARGV_CHANGED)
  }, 60_000)

  // Review 7b-4, S3.
  it('a passing probe counts only for its own distro: picking another one probes again there', async () => {
    fw.config({ distros: [{ name: 'Ubuntu', state: 'Running', version: 2, default: true }, { name: 'Other', state: 'Stopped', version: 2 }] })
    expect((await ensureProbe(fw.engineerHome)).distro).toBe('Ubuntu')
    fw.config({ probe: { exec: 'started' } })
    setWslForTests({ distro: 'Other', home: fw.home })
    await expect(ensureProbe(fw.engineerHome)).rejects.toThrow(/exec markos-interop-check\.exe \(open:started\)/)
  }, 90_000)

  // Review 7b-4, N1.
  it('a command longer than Windows can start is refused plainly', async () => {
    const id = 'n1-abc'
    const work = path.join(fw.engineerHome, 'work', id)
    fs.mkdirSync(work, { recursive: true })
    const place = runPlace({ id, work }, fw.engineerHome, 'agent', { fresh: true })
    const w = await wslContext()
    expect(() => sandboxCommand(['claude', '--system-prompt', 'x'.repeat(40_000)], { place, phase: 'agent', root: fw.engineerHome, wsl: w, childEnv: {} })).toThrow(TOO_LONG_FOR_WINDOWS)
    const fine = sandboxCommand(['claude', '--system-prompt', 'x'.repeat(2_000)], { place, phase: 'agent', root: fw.engineerHome, wsl: w, childEnv: {} })
    expect(windowsCommandLineLength(fine.file, fine.args)).toBeLessThan(32_767)
    expect(windowsCommandLineLength('a', ['b c', 'd"e\\'])).toBe(1 + 3 + 3 + 3 + 4 + 3 + 2)
  })

  it('git runs inside, with its shields as argv (env -i), Linux paths, and the token never in what reaches WSL', async () => {
    const saved = { t: process.env.GITHUB_TOKEN, w: process.env.WSLENV }
    process.env.GITHUB_TOKEN = 'ghp_markosWslTokenNeverInside0000000000'
    process.env.WSLENV = 'GITHUB_TOKEN/u'
    try {
      const repo = path.join(fw.hostHome, 'repo one')
      fs.mkdirSync(repo, { recursive: true })
      await git(['init', '-q', '-b', 'main'], { cwd: repo, root: fw.engineerHome })
      expect(fs.existsSync(path.join(repo, '.git', 'HEAD'))).toBe(true)
      const call = fw.calls().filter(c => Array.isArray(c.argv)).pop()!
      const a = call.argv as string[]
      expect(a.slice(0, 5)).toEqual(['-d', 'Ubuntu', '--cd', '/home/tester/repo one', '--exec'])
      expect(a.slice(5, 7)).toEqual(['/usr/bin/env', '-i'])
      expect(a).toContain('GIT_CONFIG_NOSYSTEM=1')
      expect(a.find(x => x.startsWith('GIT_CONFIG_GLOBAL='))).toBe('GIT_CONFIG_GLOBAL=/home/tester/.local/share/markos-engineer/shield/empty-gitconfig')
      expect(a).toContain('core.hooksPath=/home/tester/.local/share/markos-engineer/shield/empty-hooks')
      const seen = JSON.stringify(fw.calls())
      expect(seen).not.toContain('ghp_markosWslTokenNeverInside')
      expect(seen).not.toContain('WSLENV')
    } finally {
      for (const [k, v] of [['GITHUB_TOKEN', saved.t], ['WSLENV', saved.w]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v }
    }
  }, 60_000)

  it('the free space is read inside the distro (df): 1.9 GB refuses, 2.1 GB doesn’t (D116)', async () => {
    setWindowsDiskForTests({ reg: null, free: { 'C:\\': 500 * 1024 ** 3 } })
    const saved = process.env.LOCALAPPDATA
    process.env.LOCALAPPDATA = 'C:\\Users\\a\\AppData\\Local'
    try {
      fw.config({ dfAvailableKb: Math.round(1.9 * 1024 * 1024) })
      expect(await lowDisk(fw.engineerHome)).toBe(LOW_DISK)
      fw.config({ dfAvailableKb: Math.round(2.1 * 1024 * 1024) })
      expect(await lowDisk(fw.engineerHome)).toBeNull()
      expect(fw.calls().some(c => (c.argv as string[] | undefined)?.includes('df'))).toBe(true)
    } finally { setWindowsDiskForTests(null); if (saved === undefined) delete process.env.LOCALAPPDATA; else process.env.LOCALAPPDATA = saved }
  })

  // Review 7b-4, S2: the distro's disk is a file on a Windows drive that grows as it fills.
  it('the Windows drive under the distro counts too: the smaller of the two; a reading that fails refuses with its own line', async () => {
    const saved = process.env.LOCALAPPDATA
    process.env.LOCALAPPDATA = 'C:\\Users\\a\\AppData\\Local'
    const reg = 'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss\\{a}\r\n    DistributionName    REG_SZ    Ubuntu\r\n    BasePath    REG_SZ    E:\\WSL\\Ubuntu\r\n'
    try {
      fw.config({ dfAvailableKb: 400 * 1024 * 1024 })
      // 400 GB inside the distro's disk, 1.5 GB left on E: where that disk lives: refused.
      setWindowsDiskForTests({ reg, free: { 'E:\\': 1.5 * 1024 ** 3, 'C:\\': 500 * 1024 ** 3 } })
      expect(await lowDisk(fw.engineerHome)).toBe(LOW_DISK)
      setWindowsDiskForTests({ reg, free: { 'E:\\': 3 * 1024 ** 3 } })
      expect(await lowDisk(fw.engineerHome)).toBeNull()
      // reg.exe failing: %LOCALAPPDATA%'s drive.
      setWindowsDiskForTests({ reg: null, free: { 'C:\\': 1 * 1024 ** 3 } })
      expect(await lowDisk(fw.engineerHome)).toBe(LOW_DISK)
      // That drive can't be read: refused, never run blind.
      setWindowsDiskForTests({ reg, free: {} })
      expect(await lowDisk(fw.engineerHome)).toBe(WINDOWS_DISK_UNREAD)
      // df inside failing: refused too.
      setWindowsDiskForTests({ reg, free: { 'E:\\': 300 * 1024 ** 3 } })
      fw.config({ distros: [{ name: 'Other', version: 2 }] })
      expect(await lowDisk(fw.engineerHome)).toBe(DISK_UNREAD)
    } finally { setWindowsDiskForTests(null); if (saved === undefined) delete process.env.LOCALAPPDATA; else process.env.LOCALAPPDATA = saved }
  })

  it('removal runs inside the distro, checked there: a copy goes; a link in its place, and what it leads to, stay (D116)', async () => {
    const root = fw.engineerHome
    const work = path.join(root, 'work', 'c1-abc')
    const gitDir = path.join(root, 'git', 'c1-abc')
    for (const d of [work, gitDir]) { fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'f'), 'x') }
    const before = fw.calls().length
    // Review 7b-4, S7: one async wsl.exe call, so MarkOS's server keeps serving meanwhile.
    let ticked = false
    const removing = removeCopy({ work, gitDir }, root)
    setImmediate(() => { ticked = true })
    await removing
    expect(ticked).toBe(true)
    expect(fs.existsSync(work) || fs.existsSync(gitDir)).toBe(false)
    const calls = fw.calls().slice(before).filter(c => Array.isArray(c.argv))
    expect(calls).toHaveLength(1)
    expect(calls[0].argv).toEqual(['-d', 'Ubuntu', '--cd', '/', '--exec', '/bin/sh', '-c', REMOVE_SH, 'markos-remove', `${fw.home}/.local/share/markos-engineer`, `${fw.home}/.local/share/markos-engineer/work/c1-abc`, 'work', `${fw.home}/.local/share/markos-engineer/git/c1-abc`, 'git'])
    // A removal that fails inside (a stopped distro, a check that can't run) removes nothing and says so (N4).
    for (const d of [work, gitDir]) { fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'f'), 'x') }
    fw.config({ removeFails: true })
    await expect(removeCopy({ work, gitDir }, root)).rejects.toThrow(NOT_A_COPY)
    expect(fs.existsSync(path.join(work, 'f')) && fs.existsSync(path.join(gitDir, 'f'))).toBe(true)
    fw.config({ removeFails: false })
    const away = path.join(fw.hostHome, 'away')
    fs.mkdirSync(away)
    fs.writeFileSync(path.join(away, 'keep.txt'), 'keep me\n')
    const linked = path.join(root, 'work', 'c2-abc')
    fs.symlinkSync(away, linked, process.platform === 'win32' ? 'junction' : 'dir')
    await expect(removeCopy({ work: linked, gitDir: path.join(root, 'git', 'c2-abc') }, root)).rejects.toThrow(NOT_A_COPY)
    expect(fs.existsSync(path.join(away, 'keep.txt'))).toBe(true)
    fs.rmSync(path.join(root, 'work'), { recursive: true })
    fs.symlinkSync(away, path.join(root, 'work'), process.platform === 'win32' ? 'junction' : 'dir')
    fs.mkdirSync(path.join(away, 'c3-abc'))
    await expect(removeCopy({ work: path.join(root, 'work', 'c3-abc'), gitDir: path.join(root, 'git', 'c3-abc') }, root)).rejects.toThrow(NOT_A_COPY)
    expect(fs.existsSync(path.join(away, 'c3-abc'))).toBe(true)
  })
})

// Review 7b-4, S7: the removal's fixed text under a real shell with GNU stat and realpath (Linux:
// CI's ubuntu runners and the Linux rehearsal). The stand-in only emulates it.
const linuxReason = process.platform === 'linux' ? '' : 'needs Linux (GNU stat -c and realpath -e)'
describe.skipIf(!!linuxReason)(`the removal script under a real shell${linuxReason ? ` (skipped: ${linuxReason})` : ''}`, () => {
  const run = (root: string, id: string) => spawnSync('/bin/sh', ['-c', REMOVE_SH, 'markos-remove', root, path.join(root, 'work', id), 'work', path.join(root, 'git', id), 'git'], { encoding: 'utf8' })
  it('removes a plain copy; refuses a link in its place, a link above it, or a path that climbs out; one already gone is fine', () => {
    const root = fs.mkdtempSync(path.join(tmp, 'rm-root-'))
    const away = fs.mkdtempSync(path.join(tmp, 'rm-away-'))
    fs.writeFileSync(path.join(away, 'keep.txt'), 'keep me\n')
    for (const d of ['work/a', 'git/a']) { fs.mkdirSync(path.join(root, d), { recursive: true }); fs.writeFileSync(path.join(root, d, 'f'), 'x') }
    expect(run(root, 'a').status).toBe(0)
    expect(fs.existsSync(path.join(root, 'work', 'a')) || fs.existsSync(path.join(root, 'git', 'a'))).toBe(false)
    expect(run(root, 'a').status).toBe(0)
    fs.symlinkSync(away, path.join(root, 'work', 'b'))
    fs.mkdirSync(path.join(root, 'git', 'b'))
    expect(run(root, 'b').status).not.toBe(0)
    expect(fs.existsSync(path.join(away, 'keep.txt')) && fs.existsSync(path.join(root, 'git', 'b'))).toBe(true)
    const r = spawnSync('/bin/sh', ['-c', REMOVE_SH, 'markos-remove', root, path.join(root, 'work', '..', '..', path.basename(away)), 'work', path.join(root, 'git', 'c'), 'git'], { encoding: 'utf8' })
    expect(r.status).not.toBe(0)
    expect(fs.existsSync(path.join(away, 'keep.txt'))).toBe(true)
    fs.rmSync(path.join(root, 'work'), { recursive: true })
    fs.symlinkSync(away, path.join(root, 'work'))
    fs.mkdirSync(path.join(away, 'd'))
    expect(run(root, 'd').status).not.toBe(0)
    expect(fs.existsSync(path.join(away, 'd'))).toBe(true)
  })
})

// Review 7b-4, B1: the probe script's own interop check, run for real here (no WSL, no sandbox): a
// system with no interop refuses the "MZ" file as a program, and Node then runs it as a shell
// script, which prints the marker. That is the one outcome that counts as blocked.
// A Linux with a handler for "MZ" files (Wine or Mono's binfmt entry, or WSL's own) would start it:
// skipped there, with the reason, since what it checks is a system with none.
const mzHandler = (() => {
  try {
    const dir = '/proc/sys/fs/binfmt_misc'
    return fs.readdirSync(dir).some(n => { try { const t = readSource(path.join(dir, n)); return /^enabled/m.test(t) && /^magic 4d5a/im.test(t) } catch { return false } })
  } catch { return false }
})()
const interopReason = process.platform === 'win32' ? 'Windows' : mzHandler ? 'this Linux has a handler for "MZ" files' : ''
describe.skipIf(!!interopReason)(`the probe script’s interop check, run for real (no WSL here)${interopReason ? ` (skipped: ${interopReason})` : ''}`, () => {
  it('a system that refuses the "MZ" file reads ENOEXEC, and the environment has no WSL_INTEROP', () => {
    const dir = fs.mkdtempSync(path.join(tmp, 'interop-'))
    fs.writeFileSync(path.join(dir, 'probe.js'), PROBE_SCRIPT)
    const args = { remote: false, ports: [], socket: null, outside: path.join(dir, 'outside.txt'), reads: {}, realHome: dir, gitPointer: [], exec: null, signalPid: null, interop: WSL_INTEROP_EXE, refused: INTEROP_REFUSED }
    const r = spawnSync(process.execPath, ['probe.js', JSON.stringify(args)], { cwd: dir, encoding: 'utf8', env: { PATH: '/usr/bin:/bin' } as unknown as NodeJS.ProcessEnv, timeout: 30_000 })
    const out = JSON.parse(r.stdout.trim().split('\n').pop()!)
    expect(out[`exec ${WSL_INTEROP_EXE}`]).toBe('ENOEXEC')
    expect(out['env WSL_INTEROP']).toBe('unset')
    expect(readSource(path.join(dir, WSL_INTEROP_EXE)).startsWith('MZ\n')).toBe(true)
  })
})
