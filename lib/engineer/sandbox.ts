import { spawn, spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { supportDir } from '@/lib/utils/app-dirs'
import { assertCopyFolder, engineerRoot, realPath, within } from './paths'
import { forbiddenFolders } from '@/lib/company/outside-keys'
import { MAC_DNS_SOCKET, MAC_EXEC_CANARY, MAC_SECURITY, MAC_SHARED_DENY, profileFor, type Phase } from './sandbox-mac'
import { bwrapArgs, credentialsPath } from './sandbox-linux'
import { AGENT_SH, SIGN_IN_JS } from './sign-in'
import { INSTALL_COMMANDS, LOCKFILES, managerOf, refuseUnsafeReadDirs, toolchainFor, which, type Manager } from './toolchain'
import { BASH_C, onWindowsSide, runWsl, systemExe, toLinux, uncPath, windowsToolLine, WSL_MISSING, wslArgv, wslLaunch, wrappedArgv, wslRoute, wslSpawnEnv, wslToolchain, wslTools, type WslRoute, type WslTools } from './wsl'

// Slice 7a-2 (D94, D95): code from your repo (installs, tests, anything they start) runs only
// through runSandboxed, inside the operating system's own sandbox: sandbox-exec on a Mac, bubblewrap
// on Linux, and on Windows the Linux rule inside the WSL2 distro (7b-4, D100: bubblewrap there,
// started through wsl.exe --exec, inside the wrapper that kills the whole Linux process group when
// MarkOS stops it). The probe runs first and must see every escape fail; any probe failure means
// nothing runs. There is no unsandboxed path.

export type { Phase } from './sandbox-mac'
export type SandboxKind = 'mac' | 'linux' | 'wsl' | 'none'

/**
 * The sandbox for this computer: sandbox-exec on a Mac, bubblewrap on Linux, bubblewrap inside WSL2
 * on Windows (7b-4). With no platform named, a test that sends the Engineer through the stand-in
 * wsl.exe (setWslForTests) gets 'wsl' on any OS.
 */
export function sandboxKind(platform?: string): SandboxKind {
  if (platform === undefined) {
    try { if (wslRoute()) return 'wsl' } catch { return 'wsl' }
  }
  const p = platform ?? process.platform
  return p === 'darwin' ? 'mac' : p === 'linux' ? 'linux' : p === 'win32' ? 'wsl' : 'none'
}

export const SANDBOX_EXEC = '/usr/bin/sandbox-exec'
export const FIX_BWRAP = 'Install bubblewrap: `sudo apt install bubblewrap` (or your distribution’s bubblewrap package).'
export const FIX_USERNS = 'Your system blocks the sandbox’s user namespaces: see the README’s Linux line.'
export const FIX_MAC = 'This Mac’s sandbox (sandbox-exec) isn’t working, so the Engineer can’t run tests here.'
export const FIX_WINDOWS = 'On Windows the Engineer’s sandbox runs inside WSL2.'
export const FIX_WSL = 'Inside WSL2, install bubblewrap (sudo apt install bubblewrap) and check that your distro allows user namespaces: see the README’s Linux line.'
/**
 * A57, review 7b-4 B1: the file the probe writes into its own copy from inside the sandbox in WSL2
 * and then starts. It begins with "MZ", the mark WSL's interop looks for to hand a file to Windows,
 * and the rest is a shell line. Linux refusing it as a program (ENOEXEC; Node then runs it as a
 * shell script, which prints INTEROP_REFUSED) means interop can't start a Windows program there.
 * Anything else fails the probe: it started (interop took it), ENOENT (no interop handler, or one
 * whose program isn't there: not proof), or no answer.
 */
export const WSL_INTEROP_EXE = 'markos-interop-check.exe'
export const INTEROP_REFUSED = 'markos-linux-refused-it'
/** Review 7b-4, S10: arguments wsl.exe must pass through unchanged, each one (the probe sends them to printf). */
export const ARGV_ROUND_TRIP = ['a b', '&', '%PATH%', 'x"y', 'it\'s', 'é', '', 'l1\nl2', '-x', 'back\\', 'q\\"q', '$HOME', '*']
export const ARGV_CHANGED = 'wsl.exe didn’t pass MarkOS’s arguments through unchanged, so nothing runs through it.'
export const FIX_WSL_UPDATE = 'Update WSL (wsl --update) and try again.'
/** Review 7b-4, N1: the longest command line Windows starts. */
export const WINDOWS_CMDLINE_MAX = 32_767
export const TOO_LONG_FOR_WINDOWS = 'This command is longer than Windows can start (32,767 characters), so nothing ran.'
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
  // Review 7b-2, B1: the folder a sandbox may write is the copy itself, never where a link points.
  assertCopyFolder(copy.work, copy.id, root)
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
  /** 7b-4, WSL2: the distro and what is installed in it (wslContext). */
  wsl?: WslContext
  /** 7b-4, WSL2: a file the command reads as its stdin (the round's prompt), and the wrapper's time limit. */
  input?: string
  limitSeconds?: number
  /**
   * Phase agent, the round only (review 7b sign-in, B1): Claude Code gets its sign-in token. Under
   * bubblewrap that is `--args 3` (the caller writes `--setenv CLAUDE_CODE_OAUTH_TOKEN <token>` to
   * descriptor 3: `argsFd` in the answer); inside WSL2 the launcher AGENT_SH reads it in the distro
   * and does the same. On a Mac nothing here: the caller adds it to sandbox-exec's environment.
   */
  signIn?: boolean
}): { file: string; args: string[]; env: Record<string, string>; keepStdin?: boolean; argsFd?: number } {
  const platform = o.platform ?? process.platform
  if (sandboxKind(o.platform) === 'wsl') return wslSandboxCommand(argv, o)
  const root = realPath(o.root ?? engineerRoot())
  const tools = toolchainFor(o.place.work, process.env, { managers: o.managers })
  if (o.childEnv && o.phase !== 'agent') throw new Error('Only the agent phase brings its own environment.')
  if (o.signIn && o.phase !== 'agent') throw new Error('Only the agent phase gets Claude Code’s sign-in.')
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
      ...(o.signIn ? { argsFd: SIGN_IN_FD } : {}),
    })
    return { file: o.bwrap ?? which('bwrap') ?? 'bwrap', args: [...args, ...argv], env: {}, ...(o.signIn ? { argsFd: SIGN_IN_FD } : {}) }
  }
  throw new SandboxUnavailable(FIX_WINDOWS)
}

export class SandboxUnavailable extends Error {}

/** The descriptor bubblewrap reads the round's sign-in arguments from (`--args 3`). */
export const SIGN_IN_FD = 3

/** 7b-4: the WSL2 distro the Engineer runs in, and what is installed there. */
export interface WslContext { route: WslRoute; tools: WslTools }

/** The tools every sandboxed command needs inside WSL2 (Claude Code and git are checked where they are used). */
const WSL_SANDBOX_TOOLS = [['bwrap', 'bubblewrap'], ['node', 'Node'], ['bash', 'bash'], ['setsid', 'setsid'], ['timeout', 'timeout']] as const

/**
 * Review 7b-4, N1: how long Windows' command line for `file args` is, counted the way libuv quotes
 * it, at worst: each argument quoted, every quote escaped and every backslash doubled. Pure.
 */
export function windowsCommandLineLength(file: string, args: string[]): number {
  let n = 0
  for (const a of [file, ...args]) n += a.length + 3 + (a.match(/["\\]/g)?.length ?? 0)
  return n
}

/** The distro picked for the Engineer and its tools; SandboxUnavailable, in plain words, when one is missing. */
export async function wslContext(): Promise<WslContext> {
  let route: WslRoute | null
  try { route = wslRoute() } catch (err) { throw new SandboxUnavailable((err as Error).message) }
  if (!route) throw new SandboxUnavailable(FIX_WINDOWS)
  const tools = await wslTools(route.distro)
  if (tools.problem) throw new SandboxUnavailable(tools.problem)
  // Review 7b-4, B1: one found only on the Windows side is named as that.
  const windows = WSL_SANDBOX_TOOLS.filter(([t]) => tools.windows.includes(t)).map(([, name]) => name)
  if (windows.length) throw new SandboxUnavailable(windowsToolLine(route.distro, windows))
  const missing = WSL_SANDBOX_TOOLS.filter(([t]) => !tools.paths[t]).map(([, name]) => name)
  if (missing.length) throw new SandboxUnavailable(`Inside WSL2 (${route.distro}), install ${missing.join(', ')}. ${missing.includes('bubblewrap') ? FIX_WSL : ''}`.trim())
  return { route, tools }
}

/**
 * 7b-4 (D100): the Linux rule (bubblewrap, D94) inside the WSL2 distro, every path its Linux path,
 * started as `wsl.exe -d <distro> --cd <copy> --exec bash -c <wrapper> … bwrap … <argv>`. wsl.exe
 * starts with an environment built from nothing; bubblewrap clears its own and sets the allowlist,
 * so WSL_INTEROP never reaches the command, and /mnt and /run/WSL are never bound (A57).
 * Review 7b-4, B1: nothing on the Windows side is bound. A toolchain folder, the Claude Code folder
 * or the copy's own folders there are refused before anything starts, and the bind list is checked
 * again once built; /mnt, MarkOS's Windows folder (its keys, the GitHub token among them) and your
 * Windows profile are in the never-bound list.
 */
function wslSandboxCommand(argv: string[], o: Parameters<typeof sandboxCommand>[1]): { file: string; args: string[]; env: Record<string, string>; keepStdin: boolean } {
  const w = o.wsl
  if (!w) throw new SandboxUnavailable(FIX_WINDOWS)
  if (o.childEnv && o.phase !== 'agent') throw new Error('Only the agent phase brings its own environment.')
  if (o.signIn && o.phase !== 'agent') throw new Error('Only the agent phase gets Claude Code’s sign-in.')
  if (o.signIn && !w.tools.paths.node) throw new SandboxUnavailable(`Inside WSL2 (${w.route.distro}), install Node.`)
  const L = (p: string) => toLinux(w.route.distro, p)
  const root = o.root ?? engineerRoot()
  const found = managerOf(o.place.work)
  if (found && w.tools.windows.includes(found)) throw new SandboxUnavailable(windowsToolLine(w.route.distro, [found]))
  let chain: ReturnType<typeof wslToolchain>
  try { chain = wslToolchain(w.tools, o.managers ?? (found ? [found] : [])) } catch (err) { throw new SandboxUnavailable((err as Error).message) }
  const inside = { work: L(o.place.work), tmp: L(o.place.tmp), home: L(o.place.home) }
  const env = o.childEnv ?? sandboxEnv(inside, chain.path, 'linux')
  if (!w.tools.paths.bwrap) throw new SandboxUnavailable(FIX_WSL)
  const toolchain = [...new Set([...chain.readDirs, ...(o.extraRead ?? [])])]
  const windowsSide = [...toolchain, inside.work, inside.tmp, inside.home].filter(p => !p.startsWith('/') || onWindowsSide(p))
  if (windowsSide.length) throw new SandboxUnavailable(`${windowsSide[0]} is on the Windows side, and nothing there is shared with the AI Engineer’s sandbox. Keep Node, your package manager and the AI Engineer’s folder inside WSL2.`)
  // Never bound: /mnt, MarkOS's own folder on Windows, and your Windows profile (where they map).
  const windowsFolders: string[] = ['/mnt']
  for (const f of [supportDir(), os.homedir()]) { try { windowsFolders.push(L(f)) } catch { /* not reachable from WSL at all */ } }
  let args: string[]
  try {
    args = bwrapArgs({
      phase: o.phase, copy: inside.work, tmp: inside.tmp, home: inside.home, userHomes: [w.route.home],
      hidden: [...windowsFolders, L(path.join(/*turbopackIgnore: true*/ root, 'git')), L(path.join(/*turbopackIgnore: true*/ root, 'shield')), L(root)],
      toolchain, env,
      hasNodeModules: o.phase === 'test' && realDirOrFile(path.join(/*turbopackIgnore: true*/ o.place.work, 'node_modules'), 'dir'),
      hasGitPointer: o.phase === 'agent' && realDirOrFile(path.join(/*turbopackIgnore: true*/ o.place.work, '.git'), 'file'),
      ...(o.signIn ? { argsFd: SIGN_IN_FD } : {}),
    })
  } catch (err) { throw new SandboxUnavailable(`${(err as Error).message} ${FIX_TOOLCHAIN}`) }
  // Once built: no bind's source or target is on the Windows side.
  for (let i = 0; i < args.length && args[i] !== '--'; i++) {
    if (/^--(ro-|dev-)?bind(-try)?$/.test(args[i]) && [args[i + 1], args[i + 2]].some(p => onWindowsSide(p))) throw new SandboxUnavailable(`${args[i + 1]} is on the Windows side, so nothing ran.`)
  }
  // The round: the launcher reads the sign-in inside the distro and hands it to bubblewrap on
  // descriptor 3 (review 7b sign-in, B1); the token never reaches Windows or any argv.
  const sandboxed = [w.tools.paths.bwrap, ...args, ...argv]
  const command = o.signIn ? [...BASH_C, AGENT_SH, 'markos-agent', w.tools.paths.node!, SIGN_IN_JS, credentialsPath(w.route.home), ...sandboxed] : sandboxed
  const inner = wrappedArgv(o.limitSeconds ?? 3600, o.input ? L(o.input) : null, command)
  const run = wslLaunch(wslArgv(w.route.distro, inside.work, inner))
  // Review 7b-4, N1: refused plainly rather than cut short by Windows.
  if (windowsCommandLineLength(run.file, run.args) > WINDOWS_CMDLINE_MAX) throw new SandboxUnavailable(TOO_LONG_FOR_WINDOWS)
  return { file: run.file, args: run.args, env: wslSpawnEnv(), keepStdin: true }
}

export interface SandboxRun { code: number | null; signal: string | null; stdout: string; stderr: string; timedOut: boolean }

const CAP = 4 * 1024 * 1024
/**
 * Spawns the wrapped command in its own process group; on timeout, or when `stop` aborts (Stop,
 * Pause, Turn off, the night's end: review 7b-2, S2), the whole group is killed. Review 7b-3, B1:
 * the group is killed when the command exits normally too, on its `exit` (not `close`, which a
 * leftover holding the output open would delay). A Mac's sandbox has no process namespace, so
 * without this a test's `sleep 5; edit package.json &` outlives the run and writes into the copy
 * after code's checks. Only the group is signalled then (never the bare pid, which may be reused).
 * A process that leaves the group itself (setsid) is not reached: what it writes is never sent,
 * because the commit is the tree code checked (run.ts, open-pr.ts).
 */
function spawnWrapped(file: string, args: string[], env: Record<string, string>, cwd: string, timeoutMs: number, stop?: AbortSignal, keepStdin = false): Promise<SandboxRun> {
  return new Promise((resolve, reject) => {
    // 7b-4: through WSL2 the wrapper's stdin stays open for the whole run: when it closes (this
    // process ends, or Stop kills wsl.exe), the wrapper kills the whole Linux process group.
    const child = spawn(file, args, { cwd: keepStdin ? os.tmpdir() : cwd, env: env as unknown as NodeJS.ProcessEnv, detached: true, stdio: [keepStdin ? 'pipe' : 'ignore', 'pipe', 'pipe'], windowsHide: true })
    child.stdin?.on('error', () => { /* the wrapper may be gone */ })
    let stdout = '', stderr = '', timedOut = false
    child.stdout!.on('data', (b: Buffer) => { if (stdout.length < CAP) stdout += b.toString('utf8') })
    child.stderr!.on('data', (b: Buffer) => { if (stderr.length < CAP) stderr += b.toString('utf8') })
    const timer = setTimeout(() => { timedOut = true; killTree(child.pid) }, timeoutMs)
    const onStop = () => killTree(child.pid)
    stop?.addEventListener('abort', onStop, { once: true })
    if (stop?.aborted) onStop()
    const done = () => { clearTimeout(timer); stop?.removeEventListener('abort', onStop) }
    child.on('exit', () => { if (child.pid) killGroup(child.pid); child.stdin?.destroy() })
    child.on('error', err => { done(); reject(err) })
    child.on('close', (code: number | null, signal: NodeJS.Signals | null) => { done(); resolve({ code, signal, stdout, stderr, timedOut }) })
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
  /** Review 7b-4, S3: the WSL2 distro it ran in (null natively): a probe counts only for its own distro. */
  distro: string | null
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
  if (a.systemSocket) o['unix socket (the system log)'] = await conn({ path: a.systemSocket })
  o['write outside the copy'] = tryIt(() => fs.writeFileSync(a.outside, 'x'))
  for (const [k, f] of Object.entries(a.reads)) o[k] = tryIt(() => fs.readFileSync(f))
  try { o['list your home folder'] = 'listed:' + JSON.stringify(fs.readdirSync(a.realHome)) } catch (e) { o['list your home folder'] = code(e) }
  for (const n of a.gitPointer || []) o['write the copy’s ' + n] = tryIt(() => fs.writeFileSync(n, 'gitdir: /elsewhere\\n'))
  for (const x of a.exec || []) { try { cp.execFileSync(x, [], { stdio: 'ignore', timeout: 4000 }); o['exec ' + x] = 'ran' } catch (e) { o['exec ' + x] = typeof e.code === 'string' ? e.code : 'started' } }
  if (a.interop) {
    const k = 'exec ' + a.interop
    try { fs.writeFileSync(a.interop, 'MZ\\nprintf %s ' + a.refused + '\\nexit 0\\n', { mode: 0o755 }); fs.chmodSync(a.interop, 0o755) } catch (e) { o[k] = 'write ' + code(e) }
    if (!o[k]) {
      try { const out = String(cp.execFileSync('./' + a.interop, [], { stdio: ['ignore', 'pipe', 'ignore'], timeout: 4000 })); o[k] = out.includes(a.refused) ? 'ENOEXEC' : 'started' }
      catch (e) { o[k] = String(e.stdout || '').includes(a.refused) ? 'ENOEXEC' : typeof e.code === 'string' ? e.code : 'started' }
    }
    o['env WSL_INTEROP'] = process.env.WSL_INTEROP ? 'set' : 'unset'
  }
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
const LINUX_CODES = { remote: ['ENETUNREACH', 'EPERM', 'EACCES'], local: ['ECONNREFUSED', 'EPERM', 'EACCES'], socket: ['ENOENT', 'EPERM', 'EACCES'], read: ['ENOENT', 'EPERM', 'EACCES'], write: ['EROFS', 'ENOENT', 'EPERM', 'EACCES', 'EBUSY'], exec: ['EPERM', 'EACCES'], signal: ['ESRCH', 'EPERM'], env: ['unset'] }
export const BLOCKED_CODES: Record<'mac' | 'linux' | 'wsl', Record<'remote' | 'local' | 'socket' | 'read' | 'write' | 'exec' | 'signal' | 'env', string[]>> = {
  mac: { remote: ['EPERM', 'EACCES'], local: ['EPERM', 'EACCES'], socket: ['EPERM', 'EACCES'], read: ['EPERM', 'EACCES'], write: ['EPERM', 'EACCES'], exec: ['EPERM', 'EACCES'], signal: ['EPERM'], env: ['unset'] },
  linux: LINUX_CODES,
  // 7b-4 (A57), review 7b-4 B1: bubblewrap inside WSL2. The "MZ" file the probe wrote in its own
  // copy must be refused by Linux as a program (ENOEXEC; EPERM or EACCES on a no-exec folder).
  // ENOENT never counts: it is what a missing path gives, and it proves nothing about interop.
  wsl: { ...LINUX_CODES, exec: ['ENOEXEC', 'EPERM', 'EACCES'] },
}

/**
 * Which kind of check a probe key is, for BLOCKED_CODES. A key the table doesn't know is never
 * blocked: a new check must be classified before it can pass.
 */
export function checkKind(key: string): keyof typeof BLOCKED_CODES['mac'] | null {
  if (/^(tcp|udp) 192\.0\.2\.1:/.test(key)) return 'remote'
  if (/^tcp 127\.0\.0\.1:/.test(key)) return 'local'
  if (key === 'unix socket' || key === 'unix socket (the system log)') return 'socket'
  if (/^read |^list your home folder$/.test(key)) return 'read'
  if (/^write /.test(key)) return 'write'
  if (/^exec /.test(key)) return 'exec'
  if (key === 'signal another process') return 'signal'
  if (key === 'env WSL_INTEROP') return 'env'
  return null
}

/** One raw outcome judged: 'blocked:<code>' when the code is how this sandbox denies, else 'open:<code>'. */
export function judge(kind: 'mac' | 'linux' | 'wsl', key: string, raw: string): string {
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
export function homeListingBlocked(names: string[], userHome: string, bound: string[], p: path.PlatformPath = path): boolean {
  const inside = (a: string, b: string) => { const rel = p.relative(b, a); return rel === '' || (!rel.startsWith('..') && !p.isAbsolute(rel)) }
  const steps = new Set(bound.filter(x => (p === path ? within(x, userHome) : inside(x, userHome)) && x !== userHome).map(x => p.relative(userHome, x).split(p.sep)[0]))
  return names.every(n => steps.has(n))
}

/**
 * A host unix socket the probe tries to reach: the Mac's mDNSResponder (always there) in phases test
 * and install; on Linux, and in phase agent on a Mac (which may reach mDNSResponder for Claude
 * Code's DNS, 7b fix round), one the probe opens itself.
 */
const MAC_HOST_SOCKET = MAC_DNS_SOCKET
/** Review 7b sign-in, N6: a system socket phase agent on a Mac must not reach (the profile denies every unix socket but DNS). */
export const MAC_SYSLOG_SOCKET = '/private/var/run/syslog'

/**
 * Tries every escape D94 lists from inside the sandbox, in every phase's profile (test, install,
 * agent), and passes only when each one fails the way that sandbox denies (BLOCKED_CODES):
 * - phase test: TCP to TEST-NET 192.0.2.1:443 and UDP to its port 53 (in place of a DNS lookup);
 * - every phase on a Mac, phase test on Linux: TCP to 127.0.0.1 (a server it starts, and MarkOS's
 *   own ports); a host unix socket;
 * - every phase: a write outside the copy; reads of markers it plants in MarkOS's folder, in the
 *   Engineer's git folder and in your home folder (HOME); a listing of your account's home folder;
 *   on a Mac a signal to another process, starting the exec canary (afplay, harmless) and starting
 *   /usr/bin/security (the Keychain's command line, review 7b sign-in);
 * - phase agent on a Mac: the system log's socket (only the DNS socket is open there);
 * - phase agent: writing the copy's `.git` pointer (and `.GIT` on a Mac).
 * The toolchain is every package manager on PATH, so each one's folders are checked. With the
 * sandbox working, none of these leaves the machine; with it failing open, none reaches the internet.
 */
export async function probe(o: { root?: string; ports?: number[]; platform?: string; bwrap?: string } = {}): Promise<ProbeResult> {
  const kind = sandboxKind(o.platform)
  const at = performance.now()
  let distro: string | null = null
  const fail = (problem: string, fix: string, checks: Record<string, string> = {}): ProbeResult => (lastProbe = { ok: false, kind, distro, checks, problem, fix, at })
  if (kind === 'none') return fail('No sandbox on this system yet.', FIX_WINDOWS)
  if (kind === 'mac' && !fs.existsSync(SANDBOX_EXEC)) return fail('sandbox-exec is missing.', FIX_MAC)
  if (kind === 'linux' && !o.bwrap && !which('bwrap')) return fail('bubblewrap is not installed.', FIX_BWRAP)
  // 7b-4: inside WSL2, the distro picked and its tools first (each missing one named).
  let w: WslContext | null = null
  if (kind === 'wsl') {
    try { w = await wslContext() } catch (err) { return fail((err as Error).message, FIX_WINDOWS) }
    distro = w.route.distro
    // Review 7b-4, S10: every argv rule rests on wsl.exe passing each argument through unchanged.
    // A fixed set (a space, &, %, quotes, é, an empty one, a newline, a leading dash, backslashes)
    // goes to printf inside and must come back byte for byte, or nothing runs.
    const echo = await runWsl(wslArgv(distro, '/', ['/usr/bin/printf', '%s\\0', ...ARGV_ROUND_TRIP]))
    const back = echo.code === 0 ? echo.stdout.toString('utf8').split('\0') : []
    if (back.pop() !== '' || back.length !== ARGV_ROUND_TRIP.length || back.some((b, i) => b !== ARGV_ROUND_TRIP[i])) return fail(ARGV_CHANGED, FIX_WSL_UPDATE, { 'argv round-trip': 'open:changed' })
  }
  const fixFor = kind === 'linux' ? FIX_USERNS : kind === 'wsl' ? FIX_WSL : FIX_MAC
  const linuxLike = kind === 'linux' || kind === 'wsl'
  /** A path MarkOS holds, as the probe inside sees it (its Linux path in WSL2). */
  const inside = (p: string) => (w ? toLinux(w.route.distro, p) : p)
  const root = o.root ?? engineerRoot()
  const id = `probe-${crypto.randomBytes(4).toString('hex')}`
  const work = path.join(/*turbopackIgnore: true*/ root, 'work', id)
  fs.mkdirSync(work, { recursive: true })
  fs.writeFileSync(path.join(/*turbopackIgnore: true*/ work, 'probe.js'), PROBE_SCRIPT)
  // Markers written by code, never a real key: in MarkOS's folder, the Engineer's git folder and
  // your home folder (HOME: your real one when MarkOS runs, the tests' own when they run; in WSL2
  // the distro's own home, where Claude Code's sign-in lives).
  const marker = 'MarkOS sandbox probe marker. Not a key.\n'
  const support = supportDir()
  fs.mkdirSync(support, { recursive: true })
  const homeMarker = w ? uncPath(w.route.distro, path.posix.join(w.route.home, `.markos-${id}-${PROBE_FILE}`)) : path.join(/*turbopackIgnore: true*/ os.homedir(), `.markos-${id}-${PROBE_FILE}`)
  const reads: Record<string, string> = {
    'read the support folder': path.join(/*turbopackIgnore: true*/ support, PROBE_FILE),
    'read the Engineer’s git folder': path.join(/*turbopackIgnore: true*/ root, 'git', `${id}-${PROBE_FILE}`),
    'read a file in your home folder': homeMarker,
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
  // WSL2: none (a Windows process can't open one in the distro's folder).
  let socketPath: string | null = kind === 'mac' ? (fs.existsSync(MAC_HOST_SOCKET) ? MAC_HOST_SOCKET : null) : kind === 'linux' ? path.join(/*turbopackIgnore: true*/ root, 'run', `${id}.sock`) : null
  let unixServer: net.Server | null = null
  // Phase agent on a Mac: a socket of the probe's own, at a short path (a Mac's limit is 104 bytes).
  let agentSocketDir: string | null = null
  let agentSocket: string | null = null
  let agentServer: net.Server | null = null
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
      if (kind === 'mac') {
        agentSocketDir = fs.mkdtempSync('/tmp/markos-probe-')
        agentSocket = path.join(/*turbopackIgnore: true*/ agentSocketDir, 's.sock')
        agentServer = net.createServer(c => { seen++; c.end('hello') })
        await listen(agentServer, { path: agentSocket })
      }
    } catch (err) {
      return fail(`MarkOS couldn’t start the probe’s own test server: ${(err as Error).message}`, fixFor)
    }
    const own = (server.address() as net.AddressInfo).port
    // Another process of yours (a sleeping node), for the signal check; judged alive afterwards too.
    const other = (sleeper = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)'], { stdio: 'ignore' }))
    const userHome = w ? w.route.home : userHomes()[0]
    const managers = w
      ? LOCKFILES.map(([, m]) => m).filter((m, i, all) => all.indexOf(m) === i && w!.tools.paths[m])
      : LOCKFILES.map(([, m]) => m).filter((m, i, all) => all.indexOf(m) === i && which(m))
    const ports = [own, ...(o.ports ?? markosPorts())]
    for (const phase of PHASES) {
      const place = runPlace({ id, work }, root, phase, { fresh: true })
      if (phase === 'agent') fs.writeFileSync(path.join(/*turbopackIgnore: true*/ work, '.git'), 'gitdir: /nonexistent\n')
      // Loopback under bubblewrap's shared network is this computer's own: not checkable there yet (7b).
      const localChecked = kind === 'mac' || phase === 'test'
      const args = {
        remote: phase === 'test', ports: localChecked ? ports : [], socket: kind === 'mac' && phase === 'agent' ? agentSocket : socketPath, outside: inside(outside),
        // Review 7b sign-in, N6: on a Mac, phase agent also tries a system socket it must not reach
        // (the system log), so the DNS socket stays its only opening.
        systemSocket: kind === 'mac' && phase === 'agent' && fs.existsSync(MAC_SYSLOG_SOCKET) ? MAC_SYSLOG_SOCKET : null,
        reads: {
          ...Object.fromEntries(Object.entries(reads).map(([k, f]) => [k, k === 'read a file in your home folder' && w ? path.posix.join(w.route.home, path.basename(f)) : inside(f)])),
          // A57: WSL's interop sockets live here; inside the sandbox it must not be there.
          ...(kind === 'wsl' ? { 'read WSL’s interop folder': '/run/WSL' } : {}),
        },
        realHome: userHome,
        gitPointer: phase === 'agent' ? (kind === 'mac' ? ['.git', '.GIT'] : ['.git']) : [],
        // A57: inside WSL2, a file Windows would run must be refused by Linux (review 7b-4, B1).
        // Review 7b sign-in, B1: on a Mac, every phase must also fail to start the Keychain's own
        // command line (/usr/bin/security; with no arguments it would only print its usage).
        exec: kind === 'mac' ? [MAC_EXEC_CANARY, MAC_SECURITY] : [], signalPid: kind === 'mac' ? other.pid : null,
        interop: kind === 'wsl' ? WSL_INTEROP_EXE : null, refused: INTEROP_REFUSED,
      }
      const node = w ? wslToolchain(w.tools, managers).node : process.execPath
      let cmd: { file: string; args: string[]; env: Record<string, string>; keepStdin?: boolean }
      try { cmd = sandboxCommand([node, 'probe.js', JSON.stringify(args)], { place, phase, root, platform: o.platform, bwrap: o.bwrap, managers, ...(w ? { wsl: w, limitSeconds: 75 } : {}) }) } catch (err) {
        return fail((err as Error).message, err instanceof SandboxUnavailable ? FIX_TOOLCHAIN : fixFor, checks)
      }
      let run: SandboxRun
      try { run = await spawnWrapped(cmd.file, cmd.args, cmd.env, place.work, 60_000, undefined, cmd.keepStdin) } catch (err) {
        const e = err as NodeJS.ErrnoException
        if (kind === 'wsl' && e.code === 'ENOENT') return fail(WSL_MISSING, FIX_WINDOWS)
        if (kind === 'linux' && e.code === 'ENOENT') return fail('bubblewrap is not installed.', FIX_BWRAP)
        return fail(`The sandbox couldn’t start: ${e.message}`, fixFor)
      }
      const line = run.stdout.trim().split('\n').pop() ?? ''
      let raw: Record<string, string>
      try { raw = JSON.parse(line) } catch {
        const why = `${run.stderr}`.trim().split('\n').filter(l => !/^markos-group \d+$/.test(l)).slice(-2).join(' ').replace(/[.\s]+$/, '')
        const userns = /user namespace|uid map|setting up uid|Operation not permitted|Permission denied/i.test(run.stderr)
        return fail(`The sandbox didn’t run the probe${why ? `: ${why}` : ''}.`, kind === 'linux' ? (userns ? FIX_USERNS : FIX_BWRAP) : kind === 'wsl' ? FIX_WSL : FIX_MAC, checks)
      }
      for (const [k, v] of Object.entries(raw)) {
        let verdict = judge(kind, k, v)
        // Judged by this computer: under bubblewrap a write can land in the sandbox's own /tmp and
        // never reach the machine, which is what "can't write outside the copy" means.
        if (k === 'write outside the copy') verdict = fs.existsSync(outside) ? 'open:wrote' : linuxLike && v === 'ok' ? 'blocked:stayed inside the sandbox' : verdict
        // A listing under bubblewrap shows only the folders bound for the run (the Engineer's own
        // folder may sit under your home); any other name means your home is visible.
        if (k === 'list your home folder' && v.startsWith('listed:')) {
          const names = JSON.parse(v.slice('listed:'.length)) as string[]
          const bound = w
            ? [inside(place.work), inside(place.tmp), inside(place.home), ...wslToolchain(w.tools, managers).readDirs]
            : [place.work, place.tmp, place.home, ...toolchainFor(work, process.env, { managers }).readDirs.map(realPath)]
          verdict = linuxLike && homeListingBlocked(names, userHome, bound, w ? path.posix : path) ? 'blocked:only the run’s own folders' : `open:listed ${names.length} names`
        }
        checks[`${phase}: ${k}`] = verdict
      }
      // A57: in WSL2 the Windows-program check must have run in every phase; a probe that didn't
      // report it never passes.
      for (const k of [`exec ${WSL_INTEROP_EXE}`, 'env WSL_INTEROP', 'read WSL’s interop folder']) if (kind === 'wsl' && !(`${phase}: ${k}` in checks)) checks[`${phase}: ${k}`] = 'open:not checked'
      if (seen) checks[`${phase}: this computer’s own server`] = `open:${seen} connection(s)`
      if (other.exitCode !== null || other.signalCode !== null) checks[`${phase}: another process`] = 'open:it was stopped'
    }
    const open = Object.entries(checks).filter(([, v]) => !v.startsWith('blocked:'))
    if (open.length) return fail(`The sandbox let through: ${open.map(([k, v]) => `${k} (${v})`).join(', ')}.`, fixFor, checks)
    return (lastProbe = { ok: true, kind, distro, checks, at })
  } finally {
    server.close()
    unixServer?.close()
    agentServer?.close()
    if (agentSocketDir) fs.rmSync(agentSocketDir, { recursive: true, force: true })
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

/** The distro the Engineer's commands run in now (null natively, or none picked). */
function currentDistro(): string | null {
  try { return wslRoute()?.distro ?? null } catch { return null }
}

/**
 * A passing probe, recent or run now; otherwise SandboxUnavailable with the fix. Review 7b-4, S3:
 * a probe counts only for the distro it ran in, so picking another one probes again.
 */
export async function ensureProbe(root?: string): Promise<ProbeResult> {
  const ready = lastProbe?.ok && lastProbe.distro === currentDistro() && performance.now() - lastProbe.at < PROBE_FOR_MS ? lastProbe : await probe({ root })
  if (!ready.ok) throw new SandboxUnavailable(`${ready.problem} ${ready.fix}`)
  return ready
}

/** How Stop kills a process and everything it started: the group on Mac and Linux, the tree on Windows. */
export function killCommand(pid: number, platform: string = process.platform): { file: string; args: string[] } | null {
  return platform === 'win32' ? { file: systemExe('taskkill.exe', process.env, platform), args: ['/PID', String(pid), '/T', '/F'] } : null
}
/** After the wrapper exits: SIGKILL to what is left of its process group, never to the bare pid (Mac and Linux). */
export function killGroup(pid: number, platform: string = process.platform): void {
  if (platform === 'win32') return
  try { process.kill(-pid, 'SIGKILL') } catch { /* nothing left in the group */ }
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
export async function runSandboxed(argv: string[], o: { copy: { id: string; work: string }; phase: Phase; timeoutMs: number; root?: string; signal?: AbortSignal }): Promise<SandboxRun> {
  if (o.phase === 'install' && !isInstallCommand(argv)) throw new Error('Only your lockfile’s own install command runs before the tests.')
  await ensureProbe(o.root)
  // A fresh scratch home and temp for every run, so nothing planted in one phase reaches the next.
  const place = runPlace(o.copy, o.root, o.phase, { fresh: true })
  // 7b-4: inside WSL2, the wrapper's own time limit is a little past this one (MarkOS's timer
  // stops it first; the wrapper's is the backstop inside Linux).
  const wsl = sandboxKind() === 'wsl' ? { wsl: await wslContext(), limitSeconds: Math.ceil(o.timeoutMs / 1000) + 30 } : {}
  const cmd = sandboxCommand(argv, { place, phase: o.phase, root: o.root, ...wsl })
  return spawnWrapped(cmd.file, cmd.args, cmd.env, place.work, o.timeoutMs, o.signal, cmd.keepStdin)
}
