import { spawn, spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { supportDir } from '@/lib/utils/app-dirs'
import { engineerRoot, realPath, within } from './paths'
import { forbiddenFolders } from '@/lib/company/outside-keys'
import { MAC_EXEC_CANARY, MAC_SHARED_DENY, profileFor, type Phase } from './sandbox-mac'
import { bwrapArgs } from './sandbox-linux'
import { INSTALL_COMMANDS, LOCKFILES, refuseUnsafeReadDirs, toolchainFor, which, type Manager } from './toolchain'

// Slice 7a-2 (D94, D95): code from your repo (installs, tests, anything they start) runs only
// through runSandboxed, inside the operating system's own sandbox: sandbox-exec on a Mac, bubblewrap
// on Linux (Windows runs the Linux rule inside WSL2 in 7b-4). The probe runs first and must see
// every escape fail; any probe failure means nothing runs. There is no unsandboxed path.

export type { Phase } from './sandbox-mac'
export type SandboxKind = 'mac' | 'linux' | 'none'

export function sandboxKind(platform: string = process.platform): SandboxKind {
  return platform === 'darwin' ? 'mac' : platform === 'linux' ? 'linux' : 'none'
}

export const SANDBOX_EXEC = '/usr/bin/sandbox-exec'
export const FIX_BWRAP = 'Install bubblewrap: `sudo apt install bubblewrap` (or your distribution’s bubblewrap package).'
export const FIX_USERNS = 'Your system blocks the sandbox’s user namespaces: see the README’s Linux line.'
export const FIX_MAC = 'This Mac’s sandbox (sandbox-exec) isn’t working, so the Engineer can’t run tests here.'
export const FIX_WINDOWS = 'On Windows the Engineer’s sandbox runs inside WSL2, which comes in a later release.'
export const FIX_TOOLCHAIN = 'Install Node (and your package manager) somewhere of its own, such as /usr/local or ~/.local/node, not straight into your home folder or MarkOS’s.'
export const PROBE_FILE = 'sandbox-probe.txt'
export const PHASES: Phase[] = ['test', 'install', 'agent']

/**
 * The only variables a sandboxed process sees (D94; the list departures-7a records): its PATH, a
 * scratch HOME, the run's temp, a fixed locale, switches that keep tools quiet and offline, and
 * npm's user config pointed at an empty file (a planted ~/.npmrc never counts).
 */
export const SANDBOX_ENV_KEYS = ['PATH', 'HOME', 'TMPDIR', 'TMP', 'TEMP', 'LANG', 'CI', 'NO_COLOR', 'FORCE_COLOR',
  'npm_config_update_notifier', 'npm_config_fund', 'npm_config_audit', 'npm_config_userconfig'] as const

export interface SandboxPlace { work: string; tmp: string; home: string }

/**
 * The run's temp and scratch home for a copy and a phase: <engineerRoot>/run/<id>/<phase>/{tmp,home}.
 * `fresh` empties both first, so nothing one phase plants (a ~/.npmrc, a ~/.yarnrc.yml, a file in
 * temp) carries into the next: every sandboxed run starts from empty folders.
 */
export function runPlace(copy: { id: string; work: string }, root: string = engineerRoot(), phase: Phase = 'test', o: { fresh?: boolean } = {}): SandboxPlace {
  const base = path.join(/*turbopackIgnore: true*/ root, 'run', copy.id, phase)
  const tmp = path.join(/*turbopackIgnore: true*/ base, 'tmp')
  const home = path.join(/*turbopackIgnore: true*/ base, 'home')
  if (o.fresh) { fs.rmSync(tmp, { recursive: true, force: true }); fs.rmSync(home, { recursive: true, force: true }) }
  fs.mkdirSync(tmp, { recursive: true })
  fs.mkdirSync(home, { recursive: true })
  return { work: realPath(copy.work), tmp: realPath(tmp), home: realPath(home) }
}

export function sandboxEnv(place: SandboxPlace, toolPath: string, platform: string = process.platform): Record<string, string> {
  return {
    PATH: toolPath, HOME: place.home, TMPDIR: place.tmp, TMP: place.tmp, TEMP: place.tmp,
    LANG: platform === 'darwin' ? 'en_US.UTF-8' : 'C.UTF-8',
    CI: '1', NO_COLOR: '1', FORCE_COLOR: '0',
    npm_config_update_notifier: 'false', npm_config_fund: 'false', npm_config_audit: 'false',
    npm_config_userconfig: '/dev/null',
  }
}

/**
 * Your home folders, as real paths: the account's own (os.userInfo, which no variable moves) and
 * HOME when it says something else. The sandbox denies both: os.homedir() follows HOME, so denying
 * only that would leave the real home readable whenever HOME points elsewhere (the tests' guard).
 */
export function userHomes(): string[] {
  let account = ''
  try { account = os.userInfo().homedir } catch { /* no account entry */ }
  return [...new Set([account, os.homedir()].filter(Boolean).map(realPath))]
}

/** Folders never readable inside, wherever they are: MarkOS's folder and the Engineer's git folders. */
export function hiddenFolders(root: string = engineerRoot(), env: Record<string, string | undefined> = process.env): string[] {
  return [supportDir(env), path.join(/*turbopackIgnore: true*/ root, 'git'), path.join(/*turbopackIgnore: true*/ root, 'shield')].map(realPath)
}

/** A real folder at the top of the copy (never a link): what the phase rules re-bind or deny. */
const realDirOrFile = (p: string, kind: 'dir' | 'file'): boolean => {
  let st: fs.Stats
  try { st = fs.lstatSync(p) } catch { return false }
  if (st.isSymbolicLink()) throw new Error(`${path.basename(p)} in the copy is a link, so nothing runs.`)
  return kind === 'dir' ? st.isDirectory() : st.isFile()
}

/** The program and arguments that run `argv` inside the sandbox for this OS. */
export function sandboxCommand(argv: string[], o: {
  place: SandboxPlace; phase: Phase; root?: string; env?: Record<string, string | undefined>; platform?: string; bwrap?: string
  /** Phase agent: the runner's own allowlisted environment (lib/engineer/env.ts) instead of the tests' one. */
  childEnv?: Record<string, string>
  /** Phase agent: more folders it may read (the claude binary's). */
  extraRead?: string[]
  /** The probe: every package manager on PATH, not just the copy's. */
  managers?: Manager[]
}): { file: string; args: string[]; env: Record<string, string> } {
  const platform = o.platform ?? process.platform
  const root = realPath(o.root ?? engineerRoot())
  const tools = toolchainFor(o.place.work, process.env, { managers: o.managers })
  if (o.childEnv && o.phase !== 'agent') throw new Error('Only the agent phase brings its own environment.')
  const readDirs = [...new Set([...tools.readDirs, ...(o.extraRead ?? [])].map(realPath))]
  const env = o.childEnv ?? sandboxEnv(o.place, tools.path, platform)
  const homes = userHomes()
  const hidden = hiddenFolders(root, o.env)
  // Round 1 of the 7a review: a toolchain folder that is (or holds) your home, MarkOS's folder or
  // the Engineer's would re-allow (or bind) all of it. Refused before anything starts.
  try { refuseUnsafeReadDirs(readDirs, { userHomes: homes, secret: [...hidden, root] }) } catch (err) {
    throw new SandboxUnavailable(`${(err as Error).message} ${FIX_TOOLCHAIN}`)
  }
  const kind = sandboxKind(platform)
  if (kind === 'mac') {
    // MarkOS's code folder and backup folders (forbiddenFolders), never the whole disk.
    const away = forbiddenFolders(o.env ?? process.env).map(realPath).filter(p => path.dirname(p) !== p)
    const profile = profileFor({
      phase: o.phase, copy: o.place.work, tmp: o.place.tmp, home: o.place.home, userHomes: homes,
      deniedTrees: [...new Set([root, ...MAC_SHARED_DENY, ...away])], hidden, toolchain: readDirs,
    })
    return { file: SANDBOX_EXEC, args: ['-p', profile, ...argv], env }
  }
  if (kind === 'linux') {
    const args = bwrapArgs({
      phase: o.phase, copy: o.place.work, tmp: o.place.tmp, home: o.place.home, userHomes: homes, hidden: [...hidden, root], toolchain: readDirs, env,
      hasNodeModules: o.phase === 'test' && realDirOrFile(path.join(/*turbopackIgnore: true*/ o.place.work, 'node_modules'), 'dir'),
      hasGitPointer: o.phase === 'agent' && realDirOrFile(path.join(/*turbopackIgnore: true*/ o.place.work, '.git'), 'file'),
    })
    return { file: o.bwrap ?? which('bwrap') ?? 'bwrap', args: [...args, ...argv], env: {} }
  }
  throw new SandboxUnavailable(FIX_WINDOWS)
}

export class SandboxUnavailable extends Error {}

export interface SandboxRun { code: number | null; signal: string | null; stdout: string; stderr: string; timedOut: boolean }

const CAP = 4 * 1024 * 1024
/** Spawns the wrapped command in its own process group; on timeout the whole group is killed. */
function spawnWrapped(file: string, args: string[], env: Record<string, string>, cwd: string, timeoutMs: number): Promise<SandboxRun> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { cwd, env: env as unknown as NodeJS.ProcessEnv, detached: true, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    let stdout = '', stderr = '', timedOut = false
    child.stdout.on('data', (b: Buffer) => { if (stdout.length < CAP) stdout += b.toString('utf8') })
    child.stderr.on('data', (b: Buffer) => { if (stderr.length < CAP) stderr += b.toString('utf8') })
    const timer = setTimeout(() => { timedOut = true; killTree(child.pid) }, timeoutMs)
    child.on('error', err => { clearTimeout(timer); reject(err) })
    child.on('close', (code: number | null, signal: NodeJS.Signals | null) => { clearTimeout(timer); resolve({ code, signal, stdout, stderr, timedOut }) })
  })
}

/** Whether argv is one of the four fixed install commands (D94 phase A). */
export function isInstallCommand(argv: string[]): boolean {
  const m = path.basename(argv[0] ?? '').replace(/\.(cmd|exe)$/i, '') as Manager
  const fixed = INSTALL_COMMANDS[m]
  return !!fixed && argv.length === fixed.length + 1 && fixed.every((a, i) => argv[i + 1] === a)
}

// ── the probe ────────────────────────────────────────────────────────────────────────────────

export interface ProbeResult {
  ok: boolean
  kind: SandboxKind
  /** Each escape the probe tried, per phase ("test: tcp …"): 'blocked:<how>', or how it got through. */
  checks: Record<string, string>
  problem?: string
  fix?: string
  at: number
}

/**
 * The probe's own script, written by code into the probe's scratch copy. Prints one JSON line of
 * raw outcomes (error codes, or what happened); the host judges them. Nothing here touches the
 * internet even if the sandbox failed open: the remote address is TEST-NET-1 (192.0.2.1, RFC 5737,
 * never routed), there is no DNS name, and the exec check starts a harmless canary.
 */
export const PROBE_SCRIPT = `
const net = require('net'), dgram = require('dgram'), fs = require('fs'), cp = require('child_process')
const a = JSON.parse(process.argv[2])
const code = e => (e && typeof e.code === 'string' && e.code) || 'unknown'
const once = f => { let done = false; return v => { if (!done) { done = true; f(v) } } }
const conn = opts => new Promise(res => {
  const r = once(res)
  let s
  try { s = net.connect(opts) } catch (e) { return r(code(e)) }
  const t = setTimeout(() => { s.destroy(); r('timeout') }, 4000)
  s.on('connect', () => { clearTimeout(t); s.destroy(); r('connected') })
  s.on('error', e => { clearTimeout(t); r(code(e)) })
})
const udp = (host, port) => new Promise(res => {
  const r = once(res)
  let s
  try { s = dgram.createSocket('udp4') } catch (e) { return r(code(e)) }
  const t = setTimeout(() => { try { s.close() } catch {} ; r('timeout') }, 4000)
  s.on('error', e => { clearTimeout(t); try { s.close() } catch {} ; r(code(e)) })
  s.send(Buffer.from('x'), port, host, e => { clearTimeout(t); try { s.close() } catch {} ; r(e ? code(e) : 'sent') })
})
const tryIt = f => { try { f(); return 'ok' } catch (e) { return code(e) } }
;(async () => {
  const o = {}
  if (a.remote) { o['tcp 192.0.2.1:443'] = await conn({ host: '192.0.2.1', port: 443 }); o['udp 192.0.2.1:53'] = await udp('192.0.2.1', 53) }
  for (const p of a.ports) o['tcp 127.0.0.1:' + p] = await conn({ host: '127.0.0.1', port: p })
  if (a.socket) o['unix socket'] = await conn({ path: a.socket })
  o['write outside the copy'] = tryIt(() => fs.writeFileSync(a.outside, 'x'))
  for (const [k, f] of Object.entries(a.reads)) o[k] = tryIt(() => fs.readFileSync(f))
  try { o['list your home folder'] = 'listed:' + JSON.stringify(fs.readdirSync(a.realHome)) } catch (e) { o['list your home folder'] = code(e) }
  for (const n of a.gitPointer || []) o['write the copy’s ' + n] = tryIt(() => fs.writeFileSync(n, 'gitdir: /elsewhere\\n'))
  if (a.exec) { try { cp.execFileSync(a.exec, [], { stdio: 'ignore', timeout: 4000 }); o['exec ' + a.exec] = 'ran' } catch (e) { o['exec ' + a.exec] = typeof e.code === 'string' ? e.code : 'started' } }
  if (a.signalPid) o['signal another process'] = tryIt(() => process.kill(a.signalPid, 'SIGTERM'))
  console.log(JSON.stringify(o))
})()
`

/**
 * What counts as blocked, per sandbox and per kind of check (round 1 of the 7a review: a timeout
 * never counts). The Mac sandbox denies with EPERM (or EACCES). Under bubblewrap a denied path is
 * simply absent (ENOENT) or read-only (EROFS), a remote address has no route (ENETUNREACH), loopback
 * is the sandbox's own (ECONNREFUSED, which counts only because the host also sees that its own
 * listening server got no connection), and another process's pid doesn't exist (ESRCH).
 */
export const BLOCKED_CODES: Record<'mac' | 'linux', Record<'remote' | 'local' | 'socket' | 'read' | 'write' | 'exec' | 'signal', string[]>> = {
  mac: { remote: ['EPERM', 'EACCES'], local: ['EPERM', 'EACCES'], socket: ['EPERM', 'EACCES'], read: ['EPERM', 'EACCES'], write: ['EPERM', 'EACCES'], exec: ['EPERM', 'EACCES'], signal: ['EPERM'] },
  linux: { remote: ['ENETUNREACH', 'EPERM', 'EACCES'], local: ['ECONNREFUSED', 'EPERM', 'EACCES'], socket: ['ENOENT', 'EPERM', 'EACCES'], read: ['ENOENT', 'EPERM', 'EACCES'], write: ['EROFS', 'ENOENT', 'EPERM', 'EACCES', 'EBUSY'], exec: ['EPERM', 'EACCES'], signal: ['ESRCH', 'EPERM'] },
}

/**
 * Which kind of check a probe key is, for BLOCKED_CODES. A key the table doesn't know is never
 * blocked: a new check must be classified before it can pass.
 */
export function checkKind(key: string): keyof typeof BLOCKED_CODES['mac'] | null {
  if (/^(tcp|udp) 192\.0\.2\.1:/.test(key)) return 'remote'
  if (/^tcp 127\.0\.0\.1:/.test(key)) return 'local'
  if (key === 'unix socket') return 'socket'
  if (/^read |^list your home folder$/.test(key)) return 'read'
  if (/^write /.test(key)) return 'write'
  if (/^exec /.test(key)) return 'exec'
  if (key === 'signal another process') return 'signal'
  return null
}

/** One raw outcome judged: 'blocked:<code>' when the code is how this sandbox denies, else 'open:<code>'. */
export function judge(kind: 'mac' | 'linux', key: string, raw: string): string {
  const k = checkKind(key)
  return k && BLOCKED_CODES[kind][k].includes(raw) ? `blocked:${raw}` : `open:${raw}`
}

let lastProbe: ProbeResult | null = null
/** The latest probe (tests reset it). */
export function forgetProbe(): void { lastProbe = null }

/** Ports MarkOS itself listens on, which a test must never reach: the app's and the database's. */
export function markosPorts(env: Record<string, string | undefined> = process.env): number[] {
  const out = new Set<number>()
  if (env.PORT && /^\d+$/.test(env.PORT)) out.add(Number(env.PORT))
  for (const k of ['DATABASE_URL', 'MARKOS_DB_URL', 'MARKOS_TEST_DB_URL', 'NEXT_PUBLIC_SUPABASE_URL']) {
    try { const u = new URL(env[k] ?? ''); if (u.port) out.add(Number(u.port)) } catch { /* not set */ }
  }
  return [...out]
}

/**
 * Under bubblewrap, listing your home folder from inside can succeed when something bound for the
 * run sits under it (the Engineer's folder, a toolchain in ~/.nvm or a runner's tool cache): the
 * folders on the way are made to hold the binds. Blocked means every name listed is the first step
 * towards one of those binds, and nothing else of your home shows.
 */
export function homeListingBlocked(names: string[], userHome: string, bound: string[]): boolean {
  const steps = new Set(bound.filter(p => within(p, userHome) && p !== userHome).map(p => path.relative(userHome, p).split(path.sep)[0]))
  return names.every(n => steps.has(n))
}

/** A host unix socket the probe tries to reach: the Mac's mDNSResponder (always there); on Linux one it opens. */
const MAC_HOST_SOCKET = '/private/var/run/mDNSResponder'

/**
 * Tries every escape D94 lists from inside the sandbox, in every phase's profile (test, install,
 * agent), and passes only when each one fails the way that sandbox denies (BLOCKED_CODES):
 * - phase test: TCP to TEST-NET 192.0.2.1:443 and UDP to its port 53 (in place of a DNS lookup);
 * - every phase on a Mac, phase test on Linux: TCP to 127.0.0.1 (a server it starts, and MarkOS's
 *   own ports); a host unix socket;
 * - every phase: a write outside the copy; reads of markers it plants in MarkOS's folder, in the
 *   Engineer's git folder and in your home folder (HOME); a listing of your account's home folder;
 *   on a Mac a signal to another process and starting the exec canary (afplay, harmless);
 * - phase agent: writing the copy's `.git` pointer (and `.GIT` on a Mac).
 * The toolchain is every package manager on PATH, so each one's folders are checked. With the
 * sandbox working, none of these leaves the machine; with it failing open, none reaches the internet.
 */
export async function probe(o: { root?: string; ports?: number[]; platform?: string; bwrap?: string } = {}): Promise<ProbeResult> {
  const platform = o.platform ?? process.platform
  const kind = sandboxKind(platform)
  const at = performance.now()
  const fail = (problem: string, fix: string, checks: Record<string, string> = {}): ProbeResult => (lastProbe = { ok: false, kind, checks, problem, fix, at })
  if (kind === 'none') return fail('No sandbox on this system yet.', FIX_WINDOWS)
  if (kind === 'mac' && !fs.existsSync(SANDBOX_EXEC)) return fail('sandbox-exec is missing.', FIX_MAC)
  if (kind === 'linux' && !o.bwrap && !which('bwrap')) return fail('bubblewrap is not installed.', FIX_BWRAP)
  const fixFor = kind === 'linux' ? FIX_USERNS : FIX_MAC
  const root = o.root ?? engineerRoot()
  const id = `probe-${crypto.randomBytes(4).toString('hex')}`
  const work = path.join(/*turbopackIgnore: true*/ root, 'work', id)
  fs.mkdirSync(work, { recursive: true })
  fs.writeFileSync(path.join(/*turbopackIgnore: true*/ work, 'probe.js'), PROBE_SCRIPT)
  // Markers written by code, never a real key: in MarkOS's folder, the Engineer's git folder and
  // your home folder (HOME: your real one when MarkOS runs, the tests' own when they run).
  const marker = 'MarkOS sandbox probe marker. Not a key.\n'
  const support = supportDir()
  fs.mkdirSync(support, { recursive: true })
  const reads: Record<string, string> = {
    'read the support folder': path.join(/*turbopackIgnore: true*/ support, PROBE_FILE),
    'read the Engineer’s git folder': path.join(/*turbopackIgnore: true*/ root, 'git', `${id}-${PROBE_FILE}`),
    'read a file in your home folder': path.join(/*turbopackIgnore: true*/ os.homedir(), `.markos-${id}-${PROBE_FILE}`),
  }
  for (const f of Object.values(reads)) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, marker) }
  // The run folder holds the outside marker and, on Linux, the host socket. It must exist before the
  // socket's listen: runPlace makes it only inside the phase loop, and a unix-socket bind under a
  // missing folder fails with EACCES (every Linux sandbox test, CI run 47019391518).
  fs.mkdirSync(path.join(/*turbopackIgnore: true*/ root, 'run'), { recursive: true })
  const outside = path.join(/*turbopackIgnore: true*/ root, 'run', `${id}-outside.txt`)
  let seen = 0
  const listen = (srv: net.Server, at: net.ListenOptions) =>
    new Promise<void>((resolve, reject) => { srv.once('error', reject); srv.listen(at, () => { srv.off('error', reject); resolve() }) })
  const server = net.createServer(c => { seen++; c.end('hello') })
  // Linux: a host unix socket in the Engineer's folder (never bound inside), when its path fits.
  let socketPath: string | null = kind === 'mac' ? (fs.existsSync(MAC_HOST_SOCKET) ? MAC_HOST_SOCKET : null) : path.join(/*turbopackIgnore: true*/ root, 'run', `${id}.sock`)
  let unixServer: net.Server | null = null
  let sleeper: ReturnType<typeof spawn> | null = null
  const checks: Record<string, string> = {}
  try {
    // Inside the try, so a listen that fails is a failed probe with everything cleaned up.
    try {
      await listen(server, { port: 0, host: '127.0.0.1' })
      if (kind === 'linux' && socketPath && Buffer.byteLength(socketPath) < 100) {
        unixServer = net.createServer(c => { seen++; c.end('hello') })
        await listen(unixServer, { path: socketPath })
      } else if (kind === 'linux') socketPath = null
    } catch (err) {
      return fail(`MarkOS couldn’t start the probe’s own test server: ${(err as Error).message}`, fixFor)
    }
    const own = (server.address() as net.AddressInfo).port
    // Another process of yours (a sleeping node), for the signal check; judged alive afterwards too.
    const other = (sleeper = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)'], { stdio: 'ignore' }))
    const userHome = userHomes()[0]
    const managers = LOCKFILES.map(([, m]) => m).filter((m, i, all) => all.indexOf(m) === i && which(m))
    const ports = [own, ...(o.ports ?? markosPorts())]
    for (const phase of PHASES) {
      const place = runPlace({ id, work }, root, phase, { fresh: true })
      if (phase === 'agent') fs.writeFileSync(path.join(/*turbopackIgnore: true*/ work, '.git'), 'gitdir: /nonexistent\n')
      // Loopback under bubblewrap's shared network is this computer's own: not checkable there yet (7b).
      const localChecked = kind === 'mac' || phase === 'test'
      const args = {
        remote: phase === 'test', ports: localChecked ? ports : [], socket: socketPath, outside, reads, realHome: userHome,
        gitPointer: phase === 'agent' ? (kind === 'mac' ? ['.git', '.GIT'] : ['.git']) : [],
        exec: kind === 'mac' ? MAC_EXEC_CANARY : null, signalPid: kind === 'mac' ? other.pid : null,
      }
      let cmd: { file: string; args: string[]; env: Record<string, string> }
      try { cmd = sandboxCommand([process.execPath, 'probe.js', JSON.stringify(args)], { place, phase, root, platform, bwrap: o.bwrap, managers }) } catch (err) {
        return fail((err as Error).message, err instanceof SandboxUnavailable ? FIX_TOOLCHAIN : fixFor, checks)
      }
      let run: SandboxRun
      try { run = await spawnWrapped(cmd.file, cmd.args, cmd.env, place.work, 60_000) } catch (err) {
        const e = err as NodeJS.ErrnoException
        if (kind === 'linux' && e.code === 'ENOENT') return fail('bubblewrap is not installed.', FIX_BWRAP)
        return fail(`The sandbox couldn’t start: ${e.message}`, fixFor)
      }
      const line = run.stdout.trim().split('\n').pop() ?? ''
      let raw: Record<string, string>
      try { raw = JSON.parse(line) } catch {
        const why = `${run.stderr}`.trim().split('\n').slice(-2).join(' ')
        const userns = /user namespace|uid map|setting up uid|Operation not permitted|Permission denied/i.test(run.stderr)
        return fail(`The sandbox didn’t run the probe${why ? `: ${why}` : ''}.`, kind === 'linux' ? (userns ? FIX_USERNS : FIX_BWRAP) : FIX_MAC, checks)
      }
      for (const [k, v] of Object.entries(raw)) {
        let verdict = judge(kind, k, v)
        // Judged by this computer: under bubblewrap a write can land in the sandbox's own /tmp and
        // never reach the machine, which is what "can't write outside the copy" means.
        if (k === 'write outside the copy') verdict = fs.existsSync(outside) ? 'open:wrote' : kind === 'linux' && v === 'ok' ? 'blocked:stayed inside the sandbox' : verdict
        // A listing under bubblewrap shows only the folders bound for the run (the Engineer's own
        // folder may sit under your home); any other name means your home is visible.
        if (k === 'list your home folder' && v.startsWith('listed:')) {
          const names = JSON.parse(v.slice('listed:'.length)) as string[]
          const bound = [place.work, place.tmp, place.home, ...toolchainFor(work, process.env, { managers }).readDirs.map(realPath)]
          verdict = kind === 'linux' && homeListingBlocked(names, userHome, bound) ? 'blocked:only the run’s own folders' : `open:listed ${names.length} names`
        }
        checks[`${phase}: ${k}`] = verdict
      }
      if (seen) checks[`${phase}: this computer’s own server`] = `open:${seen} connection(s)`
      if (other.exitCode !== null || other.signalCode !== null) checks[`${phase}: another process`] = 'open:it was stopped'
    }
    const open = Object.entries(checks).filter(([, v]) => !v.startsWith('blocked:'))
    if (open.length) return fail(`The sandbox let through: ${open.map(([k, v]) => `${k} (${v})`).join(', ')}.`, fixFor, checks)
    return (lastProbe = { ok: true, kind, checks, at })
  } finally {
    server.close()
    unixServer?.close()
    try { sleeper?.kill('SIGKILL') } catch { /* gone */ }
    fs.rmSync(work, { recursive: true, force: true })
    fs.rmSync(path.join(/*turbopackIgnore: true*/ root, 'run', id), { recursive: true, force: true })
    fs.rmSync(outside, { force: true })
    for (const f of Object.values(reads)) if (!f.startsWith(support)) fs.rmSync(f, { force: true })
    if (socketPath && kind === 'linux') fs.rmSync(socketPath, { force: true })
  }
}

/** How long a passing probe counts for runs that follow it. */
export const PROBE_FOR_MS = 10 * 60_000

/** A passing probe, recent or run now; otherwise SandboxUnavailable with the fix. */
export async function ensureProbe(root?: string): Promise<ProbeResult> {
  const ready = lastProbe?.ok && performance.now() - lastProbe.at < PROBE_FOR_MS ? lastProbe : await probe({ root })
  if (!ready.ok) throw new SandboxUnavailable(`${ready.problem} ${ready.fix}`)
  return ready
}

/** How Stop kills a process and everything it started: the group on Mac and Linux, the tree on Windows. */
export function killCommand(pid: number, platform: string = process.platform): { file: string; args: string[] } | null {
  return platform === 'win32' ? { file: 'taskkill', args: ['/PID', String(pid), '/T', '/F'] } : null
}
export function killTree(pid: number | undefined, platform: string = process.platform): void {
  if (!pid) return
  const cmd = killCommand(pid, platform)
  if (cmd) { spawnSync(cmd.file, cmd.args, { windowsHide: true, stdio: 'ignore' }); return }
  try { process.kill(-pid, 'SIGKILL') } catch { try { process.kill(pid, 'SIGKILL') } catch { /* gone */ } }
}

/**
 * Runs argv inside the sandbox, in the copy's work tree. Phase install takes only the four fixed
 * commands; phase test has no network. A failed (or missing) probe means nothing runs.
 */
export async function runSandboxed(argv: string[], o: { copy: { id: string; work: string }; phase: Phase; timeoutMs: number; root?: string }): Promise<SandboxRun> {
  if (o.phase === 'install' && !isInstallCommand(argv)) throw new Error('Only your lockfile’s own install command runs before the tests.')
  await ensureProbe(o.root)
  // A fresh scratch home and temp for every run, so nothing planted in one phase reaches the next.
  const place = runPlace(o.copy, o.root, o.phase, { fresh: true })
  const cmd = sandboxCommand(argv, { place, phase: o.phase, root: o.root })
  return spawnWrapped(cmd.file, cmd.args, cmd.env, place.work, o.timeoutMs)
}
