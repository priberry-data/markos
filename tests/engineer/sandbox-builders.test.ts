import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { anyCaseUnder, MAC_AGENT_MACH, MAC_DNS_SOCKET, MAC_EXEC_CANARY, MAC_EXEC_DENY, MAC_SECURITY, MAC_SHARED_DENY, profileFor, sbplString, type MacProfileInput } from '@/lib/engineer/sandbox-mac'
import { bwrapArgs, credentialsPath, type BwrapInput } from '@/lib/engineer/sandbox-linux'
import { BLOCKED_CODES, checkKind, homeListingBlocked, isInstallCommand, judge, SANDBOX_ENV_KEYS, sandboxCommand, sandboxEnv, SandboxUnavailable, SIGN_IN_FD, userHomes } from '@/lib/engineer/sandbox'
import { engineerRoot, placeOk, realPath } from '@/lib/engineer/paths'
import { packageDirOf, refuseUnsafeReadDirs } from '@/lib/engineer/toolchain'
import { git, gitBinary } from '@/lib/engineer/git'

// Slice 7a-2 (D94): the sandbox's profile and argv builders, on every OS (Windows runs only these;
// the real sandboxes run in tests/engineer/sandbox.test.ts on Mac and Linux).

const mac = (phase: MacProfileInput['phase']): MacProfileInput => ({
  phase, copy: '/eng/work/a 1', tmp: '/eng/run/a/tmp', home: '/eng/run/a/home', userHomes: ['/Users/me'],
  deniedTrees: ['/eng'], hidden: ['/Users/me/Library/Application Support/MarkOS', '/eng/git'], toolchain: ['/usr/local/Cellar/node/22'],
})
const linux = (phase: BwrapInput['phase']): BwrapInput => ({
  phase, copy: '/eng/work/a', tmp: '/eng/run/a/tmp', home: '/eng/run/a/home', userHomes: ['/home/me'], hidden: ['/home/me/.local/share/markos', '/eng/git', '/eng'],
  toolchain: ['/opt/node/22'], env: { PATH: '/opt/node/22/bin:/usr/bin', HOME: '/eng/run/a/home' },
})

describe('the Mac profile (SBPL)', () => {
  it('denies network* in every phase; install and the agent may reach remote hosts only, never localhost or a unix socket', () => {
    const test = profileFor(mac('test'))
    expect(test).toMatch(/^\(deny network\*\)$/m)
    expect(test).not.toMatch(/allow network/)
    for (const phase of ['install', 'agent'] as const) {
      const lines = profileFor(mac(phase)).split('\n')
      const deny = lines.indexOf('(deny network*)')
      const allow = lines.indexOf('(allow network-outbound (remote ip "*:*"))')
      const local = lines.indexOf('(deny network-outbound (remote ip "localhost:*"))')
      expect(deny).toBeGreaterThan(0)
      expect(allow).toBeGreaterThan(deny)
      expect(local).toBeGreaterThan(allow)
      // Nothing allows inbound or binding. Install: no unix socket at all. Agent (7b fix round): the
      // system's DNS socket alone, by its exact path, for Claude Code's own lookups.
      expect(lines.filter(l => l.startsWith('(allow network'))).toEqual(phase === 'install'
        ? ['(allow network-outbound (remote ip "*:*"))']
        : ['(allow network-outbound (remote ip "*:*"))', '(allow network-outbound (literal "/private/var/run/mDNSResponder"))'])
    }
  })

  // 7b fix round, A, then review 7b sign-in, B1: phases install and test never changed. These are
  // the exact profiles 99a2473 built for this input (captured before the 7b fix round).
  it('phases install and test are byte for byte what they were at 99a2473', () => {
    expect(profileFor(mac('install'))).toBe(AT_99A2473.install)
    expect(profileFor(mac('test'))).toBe(AT_99A2473.test)
  })

  // Review 7b sign-in, B1 (coordinator, 13 Dec 2026): nothing of the Keychain opens. With this
  // profile and its sign-in token in its environment, the real Claude Code 2.1.302 passed the preflight (departures-7b).
  it('phase agent is 99a2473’s agent profile plus exactly two lines, DNS only: the mDNSResponder socket and com.apple.dnssd.service', () => {
    const a = profileFor(mac('agent'))
    const lines = a.split('\n')
    const old = AT_99A2473.agent.split('\n')
    expect(lines.filter(l => !old.includes(l))).toEqual([
      `(allow network-outbound (literal "${MAC_DNS_SOCKET}"))`,
      '(allow mach-lookup (global-name "com.apple.dnssd.service"))',
    ])
    expect(old.filter(l => !lines.includes(l))).toEqual([])
    // Each where 7b's fix round put it: the socket after the localhost deny, the service after the mach deny.
    expect(lines.indexOf(`(allow network-outbound (literal "${MAC_DNS_SOCKET}"))`)).toBe(lines.indexOf('(deny network-outbound (remote ip "localhost:*"))') + 1)
    expect(lines.indexOf('(allow mach-lookup (global-name "com.apple.dnssd.service"))')).toBe(lines.indexOf('(deny mach-lookup)') + 1)
    expect(MAC_AGENT_MACH).toEqual(['com.apple.dnssd.service'])
    // The Keychain: never read, its securityd never looked up, its command line never started, in any phase.
    for (const phase of ['install', 'test', 'agent'] as const) {
      const p = profileFor(mac(phase))
      expect(p).not.toMatch(/Keychains|SecurityServer/)
      expect(p.split('\n').find(l => l.startsWith('(deny process-exec'))).toContain(`(literal "${MAC_SECURITY}")`)
    }
    expect(MAC_EXEC_DENY).toEqual(['/usr/bin/open', '/usr/bin/osascript', MAC_SECURITY, '/usr/bin/pbcopy', MAC_EXEC_CANARY])
    expect(lines.filter(l => l.startsWith('(allow file-write*'))).toEqual(['(allow file-write* (subpath "/eng/work/a 1") (subpath "/eng/run/a/tmp") (subpath "/eng/run/a/home") (literal "/dev/null"))'])
  })

  it('every phase denies signals to processes outside the sandbox', () => {
    for (const phase of ['test', 'install', 'agent'] as const) expect(profileFor(mac(phase))).toMatch(/^\(deny signal \(target others\)\)$/m)
  })

  it('phase test keeps node_modules read-only and phase agent the .git pointer, in any case, after the write allow', () => {
    const t = profileFor(mac('test')).split('\n')
    const a = profileFor(mac('agent')).split('\n')
    const allowT = t.findIndex(l => l.startsWith('(allow file-write*'))
    const nm = t.findIndex(l => l.includes('[nN][oO][dD][eE]_[mM][oO][dD][uU][lL][eE][sS]'))
    expect(nm).toBeGreaterThan(allowT)
    expect(t[nm]).toBe('(deny file-write* (regex #"^/eng/work/a 1/[nN][oO][dD][eE]_[mM][oO][dD][uU][lL][eE][sS](/.*)?$"))')
    const allowA = a.findIndex(l => l.startsWith('(allow file-write*'))
    const git = a.findIndex(l => l.includes('\\.[gG][iI][tT]'))
    expect(git).toBeGreaterThan(allowA)
    expect(profileFor(mac('test'))).not.toMatch(/\[gG\]\[iI\]\[tT\]/)
    expect(profileFor(mac('agent'))).not.toMatch(/\[nN\]\[oO\]/)
    expect(anyCaseUnder('/a.b/c+d', '.git')).toBe('(regex #"^/a\\.b/c\\+d/\\.[gG][iI][tT]$")')
    expect(() => anyCaseUnder('/a"b', '.git')).toThrow()
  })

  it('denies every write, then allows only the copy, the run’s temp, the scratch home and /dev/null', () => {
    const p = profileFor(mac('test'))
    expect(p).toMatch(/^\(deny file-write\*\)$/m)
    expect(p).toContain('(allow file-write* (subpath "/eng/work/a 1") (subpath "/eng/run/a/tmp") (subpath "/eng/run/a/home") (literal "/dev/null"))')
    // Review 7b-2, B1: the folders themselves can't be removed or replaced (what is inside stays writable).
    const lines = p.split('\n')
    const own = lines.indexOf('(deny file-write* (literal "/eng/work/a 1") (literal "/eng/run/a/tmp") (literal "/eng/run/a/home"))')
    expect(own).toBeGreaterThan(lines.findIndex(l => l.startsWith('(allow file-write*')))
  })

  it('denies reads under your home and the Engineer’s folder, allows the copy and the toolchain, and hides MarkOS’s folder and the git folders after the allows', () => {
    const lines = profileFor(mac('test')).split('\n')
    const denyRead = lines.findIndex(l => l.startsWith('(deny file-read* (subpath "/Users/me")'))
    const allowRead = lines.findIndex(l => l.startsWith('(allow file-read*'))
    const hide = lines.findIndex(l => l.startsWith('(deny file-read* file-write*'))
    expect(denyRead).toBeGreaterThan(0)
    expect(lines[denyRead]).toContain('(subpath "/eng")')
    expect(lines[allowRead]).toContain('(subpath "/usr/local/Cellar/node/22")')
    expect(hide).toBeGreaterThan(allowRead)
    expect(lines[hide]).toContain('(subpath "/Users/me/Library/Application Support/MarkOS") (subpath "/eng/git")')
  })

  it('has the mach default-deny, its allowlist (empty, A51), and the exec denies', () => {
    const p = profileFor(mac('test'))
    expect(p).toMatch(/^\(deny mach-lookup\)$/m)
    expect(p).not.toMatch(/allow mach-lookup/)
    expect(profileFor({ ...mac('test'), machAllow: ['com.example.x'] })).toContain('(allow mach-lookup (global-name "com.example.x"))')
    for (const b of MAC_EXEC_DENY) expect(p).toContain(`(literal "${b}")`)
    expect(MAC_EXEC_DENY).toContain(MAC_EXEC_CANARY)
    expect(p).toMatch(/^\(deny process-exec .*\/usr\/bin\/osascript/m)
  })

  it('never writes an empty filter list, and quotes paths so one can’t break out of its string', () => {
    expect(profileFor({ ...mac('test'), hidden: [] })).not.toMatch(/\(deny file-read\* file-write\*\s*\)/)
    expect(sbplString('/a "b" \\c')).toBe('"/a \\"b\\" \\\\c"')
    expect(() => sbplString('/a\n(allow default)')).toThrow()
  })
})

describe('bubblewrap’s argv (Linux)', () => {
  // Review 7b sign-in, B1: nothing of ~/.claude is bound in any phase (the fix round's sign-in file
  // bind is gone, and review S6's home mismatch with it). The round's token comes on a descriptor.
  it('no phase binds anything of ~/.claude; phase agent alone may take more arguments from a descriptor (--args), after --clearenv and every --setenv', () => {
    expect(credentialsPath('/home/me')).toBe('/home/me/.claude/.credentials.json')
    for (const phase of ['install', 'test', 'agent'] as const) expect(bwrapArgs(linux(phase)).join(' ')).not.toContain('.claude')
    const a = bwrapArgs({ ...linux('agent'), argsFd: SIGN_IN_FD })
    expect(a.join(' ')).not.toContain('.claude')
    const at = a.indexOf('--args')
    expect(a[at + 1]).toBe('3')
    expect(at).toBeGreaterThan(a.indexOf('--clearenv'))
    expect(at).toBeGreaterThan(a.lastIndexOf('--setenv'))
    expect(at).toBeLessThan(a.indexOf('--'))
    expect(a.filter(x => x === '--args')).toHaveLength(1)
    expect(bwrapArgs(linux('agent'))).not.toContain('--args')
    // The other phases never take it, and no descriptor below 3 (stdin, stdout, stderr).
    for (const phase of ['install', 'test'] as const) expect(() => bwrapArgs({ ...linux(phase), argsFd: 3 })).toThrow(/agent phase/)
    for (const fd of [0, 1, 2, 3.5]) expect(() => bwrapArgs({ ...linux('agent'), argsFd: fd })).toThrow(/descriptor/)
  })

  it('unshares everything, dies with its parent, clears the environment and starts a new session', () => {
    const a = bwrapArgs(linux('test'))
    for (const f of ['--unshare-all', '--die-with-parent', '--clearenv', '--new-session']) expect(a).toContain(f)
    expect(a.indexOf('--')).toBe(a.length - 1)
  })

  it('never shares the network outside install and the agent', () => {
    expect(bwrapArgs(linux('test'))).not.toContain('--share-net')
    expect(bwrapArgs(linux('install'))).toContain('--share-net')
  })

  it('never binds $HOME, nor a folder holding it, nor /mnt, /run or /media; the copy is bound writable', () => {
    const a = bwrapArgs(linux('test'))
    const binds = a.flatMap((x, i) => (['--bind', '--ro-bind', '--ro-bind-try', '--bind-try'].includes(x) ? [a[i + 1]] : []))
    for (const b of binds) {
      expect(b, b).not.toBe('/home/me')
      expect(['/', '/home', '/mnt', '/run', '/media'], b).not.toContain(b)
    }
    expect(a.join(' ')).toContain('--bind /eng/work/a /eng/work/a')
    expect(() => bwrapArgs({ ...linux('test'), toolchain: ['/home'] })).toThrow(/holds your home folder/)
    expect(() => bwrapArgs({ ...linux('test'), toolchain: ['/'] })).toThrow(/holds your home folder/)
  })

  it('never binds a toolchain folder that would expose MarkOS’s folder or the Engineer’s (~/.local exposes ~/.local/share/markos)', () => {
    expect(() => bwrapArgs({ ...linux('test'), toolchain: ['/home/me/.local'] })).toThrow(/expose/)
    expect(() => bwrapArgs({ ...linux('test'), toolchain: ['/home/me/.local/share/markos/node'] })).toThrow(/expose/)
    expect(() => bwrapArgs({ ...linux('test'), toolchain: ['/eng/node/bin'] })).toThrow(/expose/)
    expect(bwrapArgs({ ...linux('test'), toolchain: ['/home/me/.local/node/bin'] }).join(' ')).toContain('--ro-bind /home/me/.local/node/bin /home/me/.local/node/bin')
  })

  it('phase test re-binds node_modules read-only after the copy; phase agent the .git pointer', () => {
    const t = bwrapArgs({ ...linux('test'), hasNodeModules: true }).join(' ')
    expect(t).toContain('--bind /eng/work/a /eng/work/a')
    expect(t.indexOf('--ro-bind /eng/work/a/node_modules /eng/work/a/node_modules')).toBeGreaterThan(t.indexOf('--bind /eng/work/a /eng/work/a'))
    const a = bwrapArgs({ ...linux('agent'), hasGitPointer: true, hasNodeModules: true }).join(' ')
    expect(a.indexOf('--ro-bind /eng/work/a/.git /eng/work/a/.git')).toBeGreaterThan(a.indexOf('--bind /eng/work/a /eng/work/a'))
    expect(a).not.toContain('node_modules')
    expect(bwrapArgs({ ...linux('test'), hasGitPointer: true }).join(' ')).not.toContain('.git')
  })

  it('sets only the variables it is given', () => {
    const a = bwrapArgs(linux('test'))
    const set = a.flatMap((x, i) => (x === '--setenv' ? [a[i + 1]] : []))
    expect(set).toEqual(['PATH', 'HOME'])
  })
})

describe('the toolchain’s folders (round 1 of the 7a review)', () => {
  const o = { userHomes: ['/Users/me'], secret: ['/Users/me/Library/Application Support/MarkOS', '/eng'] }
  it('refuses your home, a folder holding it, the disk, and a folder holding (or inside) MarkOS’s or the Engineer’s', () => {
    for (const d of ['/Users/me', '/Users', '/', '/Users/me/Library', '/Users/me/Library/Application Support/MarkOS/bin', '/eng/x']) expect(() => refuseUnsafeReadDirs([d], o), d).toThrow()
    expect(() => refuseUnsafeReadDirs(['/Users/me/bin', '/usr/local/Cellar/node/26/bin', '/Users/me/.local/node/lib/node_modules/npm'], o)).not.toThrow()
  })

  it('allows only the exact folders: a binary’s own folder, a JavaScript manager’s package folder, never the prefix', () => {
    const j = (...p: string[]) => path.join(path.sep, ...p)
    expect(packageDirOf(j('usr', 'local', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'))).toBe(j('usr', 'local', 'lib', 'node_modules', 'npm'))
    expect(packageDirOf(j('x', 'lib', 'node_modules', '@scope', 'pm', 'bin', 'pm.js'))).toBe(j('x', 'lib', 'node_modules', '@scope', 'pm'))
    expect(packageDirOf(j('Users', 'me', '.bun', 'bin', 'bun'))).toBe(j('Users', 'me', '.bun', 'bin'))
  })

  it('a node in your home folder’s own bin (~/bin/node) is refused nowhere and never re-allows your home', () => {
    const p = profileFor({ ...mac('test'), toolchain: ['/Users/me/bin'] })
    expect(p).toContain('(allow file-read* (subpath "/eng/work/a 1") (subpath "/eng/run/a/tmp") (subpath "/eng/run/a/home") (subpath "/Users/me/bin"))')
    expect(p).not.toMatch(/allow file-read\* [^\n]*\(subpath "\/Users\/me"\)/)
  })
})

/** 7b fix round, A: the profiles 99a2473 built for `mac(phase)`, captured before the change (agent: by running 99a2473's sandbox-mac.ts, 13 Dec 2026). */
const AT_99A2473 = {
  "agent": "(version 1)\n(allow default)\n(deny network*)\n(allow network-outbound (remote ip \"*:*\"))\n(deny network-outbound (remote ip \"localhost:*\"))\n(deny file-write*)\n(allow file-write* (subpath \"/eng/work/a 1\") (subpath \"/eng/run/a/tmp\") (subpath \"/eng/run/a/home\") (literal \"/dev/null\"))\n(deny file-write* (literal \"/eng/work/a 1\") (literal \"/eng/run/a/tmp\") (literal \"/eng/run/a/home\"))\n(deny file-write* (regex #\"^/eng/work/a 1/\\.[gG][iI][tT](/.*)?$\"))\n(deny file-read* (subpath \"/Users/me\") (subpath \"/eng\") (subpath \"/Users/me/Library/Application Support/MarkOS\") (subpath \"/eng/git\"))\n(allow file-read* (subpath \"/eng/work/a 1\") (subpath \"/eng/run/a/tmp\") (subpath \"/eng/run/a/home\") (subpath \"/usr/local/Cellar/node/22\"))\n(allow file-read-metadata (literal \"/eng/work\") (literal \"/eng\") (literal \"/\") (literal \"/eng/run/a\") (literal \"/eng/run\") (literal \"/usr/local/Cellar/node\") (literal \"/usr/local/Cellar\") (literal \"/usr/local\") (literal \"/usr\"))\n(deny file-read* file-write* (subpath \"/Users/me/Library/Application Support/MarkOS\") (subpath \"/eng/git\"))\n(deny mach-lookup)\n(deny signal (target others))\n(deny process-exec (literal \"/usr/bin/open\") (literal \"/usr/bin/osascript\") (literal \"/usr/bin/security\") (literal \"/usr/bin/pbcopy\") (literal \"/usr/bin/afplay\"))\n",
  "install": "(version 1)\n(allow default)\n(deny network*)\n(allow network-outbound (remote ip \"*:*\"))\n(deny network-outbound (remote ip \"localhost:*\"))\n(deny file-write*)\n(allow file-write* (subpath \"/eng/work/a 1\") (subpath \"/eng/run/a/tmp\") (subpath \"/eng/run/a/home\") (literal \"/dev/null\"))\n(deny file-write* (literal \"/eng/work/a 1\") (literal \"/eng/run/a/tmp\") (literal \"/eng/run/a/home\"))\n(deny file-read* (subpath \"/Users/me\") (subpath \"/eng\") (subpath \"/Users/me/Library/Application Support/MarkOS\") (subpath \"/eng/git\"))\n(allow file-read* (subpath \"/eng/work/a 1\") (subpath \"/eng/run/a/tmp\") (subpath \"/eng/run/a/home\") (subpath \"/usr/local/Cellar/node/22\"))\n(allow file-read-metadata (literal \"/eng/work\") (literal \"/eng\") (literal \"/\") (literal \"/eng/run/a\") (literal \"/eng/run\") (literal \"/usr/local/Cellar/node\") (literal \"/usr/local/Cellar\") (literal \"/usr/local\") (literal \"/usr\"))\n(deny file-read* file-write* (subpath \"/Users/me/Library/Application Support/MarkOS\") (subpath \"/eng/git\"))\n(deny mach-lookup)\n(deny signal (target others))\n(deny process-exec (literal \"/usr/bin/open\") (literal \"/usr/bin/osascript\") (literal \"/usr/bin/security\") (literal \"/usr/bin/pbcopy\") (literal \"/usr/bin/afplay\"))\n",
  "test": "(version 1)\n(allow default)\n(deny network*)\n(deny file-write*)\n(allow file-write* (subpath \"/eng/work/a 1\") (subpath \"/eng/run/a/tmp\") (subpath \"/eng/run/a/home\") (literal \"/dev/null\"))\n(deny file-write* (literal \"/eng/work/a 1\") (literal \"/eng/run/a/tmp\") (literal \"/eng/run/a/home\"))\n(deny file-write* (regex #\"^/eng/work/a 1/[nN][oO][dD][eE]_[mM][oO][dD][uU][lL][eE][sS](/.*)?$\"))\n(deny file-read* (subpath \"/Users/me\") (subpath \"/eng\") (subpath \"/Users/me/Library/Application Support/MarkOS\") (subpath \"/eng/git\"))\n(allow file-read* (subpath \"/eng/work/a 1\") (subpath \"/eng/run/a/tmp\") (subpath \"/eng/run/a/home\") (subpath \"/usr/local/Cellar/node/22\"))\n(allow file-read-metadata (literal \"/eng/work\") (literal \"/eng\") (literal \"/\") (literal \"/eng/run/a\") (literal \"/eng/run\") (literal \"/usr/local/Cellar/node\") (literal \"/usr/local/Cellar\") (literal \"/usr/local\") (literal \"/usr\"))\n(deny file-read* file-write* (subpath \"/Users/me/Library/Application Support/MarkOS\") (subpath \"/eng/git\"))\n(deny mach-lookup)\n(deny signal (target others))\n(deny process-exec (literal \"/usr/bin/open\") (literal \"/usr/bin/osascript\") (literal \"/usr/bin/security\") (literal \"/usr/bin/pbcopy\") (literal \"/usr/bin/afplay\"))\n"
} as const

describe('the Mac command, as sandboxCommand builds it (every OS)', () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'markos-builders-')))
  const place = { work: path.join(tmp, 'work'), tmp: path.join(tmp, 'run', 'tmp'), home: path.join(tmp, 'run', 'home') }
  for (const d of Object.values(place)) fs.mkdirSync(d, { recursive: true })
  afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }))
  const profileOf = () => sandboxCommand(['/bin/true'], { place, phase: 'test', root: path.join(tmp, 'eng'), platform: 'darwin' }).args[1]

  it('denies your account’s real home, whatever HOME says, and HOME too (round 1: os.homedir() follows HOME)', () => {
    const denyLine = profileOf().split('\n').find(l => l.startsWith('(deny file-read* '))!
    expect(denyLine).toContain(`(subpath ${sbplString(realPath(os.userInfo().homedir))})`)
    expect(denyLine).toContain(`(subpath ${sbplString(realPath(os.homedir()))})`)
    expect(userHomes()).toContain(realPath(os.userInfo().homedir))
  })

  it('denies the shared temp and volume folders, MarkOS’s code folder and backup folder', () => {
    const saved = process.env.MARKOS_BACKUP_DIR
    process.env.MARKOS_BACKUP_DIR = path.join(tmp, 'backups')
    try {
      const denyLine = profileOf().split('\n').find(l => l.startsWith('(deny file-read* '))!
      for (const d of MAC_SHARED_DENY) expect(denyLine).toContain(`(subpath "${d}")`)
      expect(denyLine).toContain(`(subpath ${sbplString(realPath(process.cwd()))})`)
      expect(denyLine).toContain(`(subpath ${sbplString(realPath(path.join(tmp, 'backups')))})`)
    } finally { if (saved === undefined) delete process.env.MARKOS_BACKUP_DIR; else process.env.MARKOS_BACKUP_DIR = saved }
  })

  // Review 7b sign-in, B1: on a Mac the sign-in reaches phase agent through sandbox-exec's environment
  // (runner.ts), so no phase names the Keychain, and the command never carries a sign-in or a descriptor.
  it('no phase names your Keychain; the round’s sign-in adds nothing to the Mac command (it goes in the environment)', () => {
    for (const phase of ['install', 'test', 'agent'] as const) {
      const cmd = sandboxCommand(['/bin/true'], { place, phase, root: path.join(tmp, 'eng'), platform: 'darwin' })
      expect(cmd.args[1]).not.toMatch(/Keychains|SecurityServer/)
    }
    const plain = sandboxCommand(['/bin/true'], { place, phase: 'agent', root: path.join(tmp, 'eng'), platform: 'darwin' })
    const signed = sandboxCommand(['/bin/true'], { place, phase: 'agent', root: path.join(tmp, 'eng'), platform: 'darwin', signIn: true })
    expect(signed).toEqual(plain)
    for (const phase of ['install', 'test'] as const) expect(() => sandboxCommand(['/bin/true'], { place, phase, root: path.join(tmp, 'eng'), platform: 'darwin', signIn: true })).toThrow(/agent phase/)
  })

  it('refuses a claude folder (or any read folder) that is your home', () => {
    expect(() => sandboxCommand(['/bin/true'], { place, phase: 'agent', root: path.join(tmp, 'eng'), platform: 'darwin', extraRead: [os.userInfo().homedir] })).toThrow(SandboxUnavailable)
  })
})

describe('the probe’s judgement (round 1 of the 7a review)', () => {
  it('only the codes each sandbox denies with count as blocked: never a timeout, never an unknown check', () => {
    expect(judge('mac', 'tcp 127.0.0.1:5432', 'EPERM')).toBe('blocked:EPERM')
    expect(judge('mac', 'tcp 127.0.0.1:5432', 'ECONNREFUSED')).toBe('open:ECONNREFUSED')
    expect(judge('mac', 'tcp 192.0.2.1:443', 'timeout')).toBe('open:timeout')
    expect(judge('linux', 'tcp 192.0.2.1:443', 'timeout')).toBe('open:timeout')
    expect(judge('linux', 'tcp 192.0.2.1:443', 'ENETUNREACH')).toBe('blocked:ENETUNREACH')
    expect(judge('mac', 'exec /usr/bin/afplay', 'started')).toBe('open:started')
    expect(judge('mac', 'a new check nobody classified', 'EPERM')).toBe('open:EPERM')
    expect(checkKind('udp 192.0.2.1:53')).toBe('remote')
    for (const k of Object.values(BLOCKED_CODES)) for (const codes of Object.values(k)) expect(codes).not.toContain('timeout')
  })
})

describe('a home listing under bubblewrap (round 1 of the 7a review)', () => {
  const home = path.join(path.sep, 'home', 'me')
  const nvm = path.join(home, '.nvm', 'versions', 'node', 'v22', 'bin')
  it('counts as blocked only when every name is the first step towards a bind (a toolchain in ~/.nvm, the Engineer’s folder)', () => {
    expect(homeListingBlocked(['.nvm'], home, [nvm])).toBe(true)
    expect(homeListingBlocked(['.nvm', '.local'], home, [nvm, path.join(home, '.local', 'share', 'markos-engineer', 'work', 'c')])).toBe(true)
    expect(homeListingBlocked([], home, [])).toBe(true)
    expect(homeListingBlocked(['.nvm', '.ssh'], home, [nvm])).toBe(false)
    expect(homeListingBlocked(['.nvm'], home, [path.join(path.sep, 'opt', 'node')])).toBe(false)
    expect(homeListingBlocked(['Documents'], home, [home])).toBe(false)
  })
})

describe('git, by absolute path (round 1 of the 7a review)', () => {
  it('never a relative PATH entry nor the folder git runs in, so a planted git can’t answer', () => {
    const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'markos-gitbin-')))
    const planted = path.join(tmp, 'copy'), real = path.join(tmp, 'real')
    const name = process.platform === 'win32' ? 'git.exe' : 'git'
    for (const d of [planted, real]) { fs.mkdirSync(d); fs.writeFileSync(path.join(d, name), '') }
    const env = { PATH: ['.', 'copy', planted, real].join(path.delimiter) }
    expect(gitBinary([planted], env)).toBe(path.join(real, name))
    expect(path.isAbsolute(gitBinary([], env))).toBe(true)
    expect(() => gitBinary([planted, real], env)).toThrow(/not installed/)
    fs.rmSync(tmp, { recursive: true, force: true })
  })
})

describe.skipIf(process.platform === 'win32')('git(), by absolute path (a git planted where it runs never answers)', () => {
  it('a git script planted first on PATH, in the folder git runs in, never runs', async () => {
    const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'markos-gitplant-')))
    const planted = path.join(tmp, 'copy')
    const marker = path.join(tmp, 'PLANTED-GIT-RAN')
    fs.mkdirSync(planted)
    fs.writeFileSync(path.join(planted, 'git'), `#!/bin/sh\ntouch '${marker}'\n`, { mode: 0o755 })
    const saved = process.env.PATH
    process.env.PATH = [planted, saved].join(path.delimiter)
    try {
      const r = await git(['--version'], { cwd: planted, root: path.join(tmp, 'eng') })
      expect(r.stdout).toMatch(/^git version/)
      expect(fs.existsSync(marker)).toBe(false)
    } finally {
      process.env.PATH = saved
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})

describe('what runs, and with what', () => {
  it('phase install takes only the four fixed commands', () => {
    expect(isInstallCommand(['npm', 'ci', '--ignore-scripts'])).toBe(true)
    expect(isInstallCommand(['/usr/local/bin/pnpm', 'install', '--frozen-lockfile', '--ignore-scripts'])).toBe(true)
    expect(isInstallCommand(['yarn', 'install', '--immutable', '--mode=skip-build'])).toBe(true)
    expect(isInstallCommand(['bun', 'install', '--frozen-lockfile', '--ignore-scripts'])).toBe(true)
    expect(isInstallCommand(['npm', 'ci'])).toBe(false)
    expect(isInstallCommand(['npm', 'install', '--ignore-scripts'])).toBe(false)
    expect(isInstallCommand(['npm', 'ci', '--ignore-scripts', '&&', 'curl'])).toBe(false)
    expect(isInstallCommand(['sh', '-c', 'npm ci --ignore-scripts'])).toBe(false)
  })

  it('the environment is the allowlist, with a scratch home and the run’s temp', () => {
    const env = sandboxEnv({ work: '/w', tmp: '/t', home: '/h' }, '/bin', 'linux')
    expect(Object.keys(env).sort()).toEqual([...SANDBOX_ENV_KEYS].sort())
    expect([env.HOME, env.TMPDIR]).toEqual(['/h', '/t'])
    // A planted ~/.npmrc never counts: npm's user config is an empty file.
    expect(env.npm_config_userconfig).toBe('/dev/null')
  })

  it('the Engineer’s folder never sits inside MarkOS’s folder, or holds it', () => {
    const env = { MARKOS_HOME: '/x/support', MARKOS_ENGINEER_HOME: '/x/eng' }
    expect(placeOk(engineerRoot(env), { env })).toBe(true)
    expect(placeOk('/x/support/eng', { env })).toBe(false)
    expect(placeOk('/x', { env })).toBe(false)
    expect(placeOk('/x/eng', { env, repos: ['/x/eng/repo'] })).toBe(false)
    expect(placeOk('/x/repo/eng', { env, repos: ['/x/repo'] })).toBe(false)
  })
})
