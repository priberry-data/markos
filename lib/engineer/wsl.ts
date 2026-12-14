import { execFile, spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { supportDir } from '@/lib/utils/app-dirs'
import { RUN_SH } from './run-sh'

// Slice 7b-4 (D100): on Windows the AI Engineer runs through WSL2. Native Windows has no sandbox
// like bubblewrap or sandbox-exec, so its tools (git, bubblewrap, Node, Claude Code) are never
// started on Windows itself: every command goes through `wsl.exe -d <distro> --cd <linux path>
// --exec <argv…>`, which passes argv with no shell (A56). Inside, the Linux rule applies (D94).
// - The copies live inside the distro (<linux home>/.local/share/markos-engineer). MarkOS's server
//   reads their files on the Windows side through \\wsl.localhost\<distro>\… (uncPath).
// - wsl.exe gets an environment built from nothing (wslSpawnEnv), with no WSLENV, so none of
//   MarkOS's variables crosses into Linux; what a command needs inside travels as its argv
//   (`env -i K=V … git`, bubblewrap's --setenv), never a secret. The GitHub token never enters WSL:
//   only MarkOS's server on Windows sends the pull request requests. The one exception, the round's
//   Claude sign-in token (review 7b sign-in), never crosses from Windows at all: inside the distro
//   the launcher (sign-in.ts, AGENT_SH) reads it from Claude Code's own file there and hands it to
//   bubblewrap on a descriptor (--args 3), so it is in no argv on either side.
// - Long commands (the sandbox, Claude Code, the probe) run inside the wrapper (./run-sh.ts):
//   killing wsl.exe alone may leave Linux processes running, so the wrapper kills the whole group
//   when its stdin closes, or when `timeout` fires.
// - Only WSL2 distros are used. A WSL1 row reads "needs WSL2".
// Tests: MARKOS_WSL_BIN names a stand-in (tests/stubs/fake-wsl.mjs), and setWslForTests sends a
// Mac or Linux run through it too; both throw outside the test runner, like 6b's TLS seam.

export const WSL_EXE = 'wsl.exe'
/**
 * Review 7b-4, N2: a Windows program of the system's own (wsl.exe, taskkill, reg.exe) by its full
 * path in %SystemRoot%\System32, never looked up: Windows would search the child's working folder
 * (the temp folder) before PATH. Elsewhere (tests on a Mac or Linux) the bare name.
 */
export function systemExe(name: string, env: Record<string, string | undefined> = process.env, platform: string = process.platform): string {
  return platform === 'win32' ? path.win32.join(env.SystemRoot || env.SYSTEMROOT || 'C:\\Windows', 'System32', name) : name
}
/** A distro name as wsl.exe prints it: letters, digits, dot, dash and underscore. */
export const DISTRO_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
export const NEEDS_WSL2 = 'needs WSL2'
export const WSL_MISSING = 'WSL isn’t installed on this computer. Install it (wsl --install) with a WSL2 distro such as Ubuntu.'
export const NO_DISTRO = 'No WSL2 distro is installed. Install one, such as Ubuntu (wsl --install -d Ubuntu).'
export const PICK_DISTRO = 'Pick the WSL2 distro the AI Engineer runs in, in Settings → AI Engineer.'

export class WslUnavailable extends Error {}

const seam = globalThis as unknown as { __markosWslForTests?: WslRoute | null }

/** The program that is wsl.exe: MARKOS_WSL_BIN in tests only (it throws anywhere else). */
export function wslBin(env: Record<string, string | undefined> = process.env, platform: string = process.platform): string {
  const test = env.MARKOS_WSL_BIN
  if (test) {
    if (!env.VITEST) throw new Error('MARKOS_WSL_BIN is for tests only')
    return test
  }
  return systemExe(WSL_EXE, env, platform)
}

/** How wsl.exe (or the tests' stand-in, a .mjs run with Node) is started. */
export function wslLaunch(args: string[], env: Record<string, string | undefined> = process.env): { file: string; args: string[] } {
  const bin = wslBin(env)
  return /\.m?js$/.test(bin) ? { file: process.execPath, args: [bin, ...args] } : { file: bin, args }
}

/**
 * The environment wsl.exe starts with: only what Windows needs to start a process (and PATH, to
 * find wsl.exe), built from nothing. No WSLENV, so no variable of MarkOS's crosses into Linux.
 */
export const WSL_SPAWN_KEYS = ['SystemRoot', 'SYSTEMROOT', 'windir', 'ComSpec', 'PATHEXT', 'PATH', 'Path', 'TEMP', 'TMP', 'USERPROFILE'] as const
export function wslSpawnEnv(parent: Record<string, string | undefined> = process.env): Record<string, string> {
  const env: Record<string, string> = {}
  for (const k of WSL_SPAWN_KEYS) if (parent[k]) env[k] = parent[k]!
  return env
}

/**
 * The argv for one command inside a distro (A56): `--exec` passes each element as it is, with no
 * shell, so a path holding a space, `&`, `%`, quotes or "é" is one argument and never a second
 * command. Pure.
 */
export function wslArgv(distro: string, cwd: string, argv: string[]): string[] {
  if (!DISTRO_NAME.test(distro)) throw new WslUnavailable(`“${distro.slice(0, 40)}” isn’t a WSL distro name.`)
  if (!cwd.startsWith('/') || cwd.includes('\0')) throw new Error('A folder inside WSL is an absolute Linux path.')
  if (!argv.length || argv.some(a => typeof a !== 'string' || a.includes('\0'))) throw new Error('A command inside WSL needs a program and plain arguments.')
  return ['-d', distro, '--cd', cwd, '--exec', ...argv]
}

/**
 * How MarkOS starts bash for its own scripts: never reading a startup file. A bash whose input is a
 * socket (how Node connects a child's input on Mac and Linux) runs ~/.bashrc as if started by a remote
 * shell, and anything that prints there would land in the round's own output (mac-arm run 49285506347).
 */
export const BASH_C = ['/bin/bash', '--noprofile', '--norc', '-c'] as const

/**
 * The argv for a long command inside the wrapper (D100): `bash --noprofile --norc -c <the wrapper's text>` with its
 * time limit in seconds and its input file (or -), then the command. Pure.
 */
export function wrappedArgv(limitSeconds: number, input: string | null, argv: string[]): string[] {
  return [...BASH_C, RUN_SH, 'markos-run', String(Math.max(1, Math.ceil(limitSeconds))), input ?? '-', ...argv]
}

// ---- the distros ---------------------------------------------------------------------------------

export interface Distro { name: string; isDefault: boolean; state: string; version: number }

/** wsl.exe's own output: UTF-16LE (with or without a BOM), or UTF-8 when it says so (A56). */
export function decodeWslOutput(raw: Buffer): string {
  if (raw.length >= 2 && raw[0] === 0xff && raw[1] === 0xfe) return raw.subarray(2).toString('utf16le')
  if (raw.length >= 3 && raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf) return raw.subarray(3).toString('utf8')
  // No BOM: UTF-16LE when most odd bytes are NUL (ASCII text in UTF-16LE).
  let nul = 0
  const n = Math.min(raw.length, 64)
  for (let i = 1; i < n; i += 2) if (raw[i] === 0) nul++
  return n >= 2 && nul >= Math.floor(n / 2) * 0.8 ? raw.toString('utf16le') : raw.toString('utf8')
}

/** Docker Desktop's own distros: listed by wsl.exe, never somewhere for the AI Engineer to work (review 7b-4, N3). */
const NOT_FOR_WORK = /^docker-desktop(-data)?$/i

/**
 * `wsl.exe -l -v`, parsed (pure): one row per distro, the name from the left (after the `*` that
 * marks the default) and VERSION from the right; STATE is what lies between, which wsl.exe words in
 * your Windows language, sometimes in two words ("Wird ausgeführt"; review 7b-4, N3). The header,
 * anything that isn't a row, and Docker Desktop's own distros are skipped.
 */
export function parseDistros(raw: Buffer | string): Distro[] {
  const text = (typeof raw === 'string' ? raw : decodeWslOutput(raw)).replace(/^\uFEFF/, '').replace(/\0/g, '')
  const out: Distro[] = []
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(\*)?\s*(\S+)\s+(\S.*?)\s+(\d+)\s*$/.exec(line)
    if (!m || !DISTRO_NAME.test(m[2]) || NOT_FOR_WORK.test(m[2])) continue
    out.push({ name: m[2], isDefault: m[1] === '*', state: m[3], version: Number(m[4]) })
  }
  return out
}

export interface DistroList {
  /** Every distro wsl.exe listed. */
  distros: Distro[]
  /** Why none can be used, in plain words (null when one can). */
  problem: string | null
}

const LIST_MS = 15_000

/** One short wsl.exe call: its exit code and output (stdout as bytes). Fails closed on a timeout. */
export function runWsl(args: string[], o: { timeoutMs?: number; input?: string; signal?: AbortSignal } = {}): Promise<{ code: number | null; stdout: Buffer; stderr: string; error: string | null }> {
  const run = wslLaunch(args)
  return new Promise(resolve => {
    const out: Buffer[] = []
    let err = ''
    let done = false
    const finish = (v: { code: number | null; error: string | null }) => { if (!done) { done = true; clearTimeout(timer); o.signal?.removeEventListener('abort', onAbort); resolve({ ...v, stdout: Buffer.concat(out), stderr: err }) } }
    // 7b fix round: Stop ends the wait (what it started inside the distro ends by its own time limit, A56).
    const onAbort = () => { try { child.kill() } catch { /* gone */ } ; finish({ code: null, error: 'aborted' }) }
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(run.file, run.args, { env: wslSpawnEnv() as NodeJS.ProcessEnv, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
    } catch (e) { return finish({ code: null, error: (e as NodeJS.ErrnoException).code ?? 'failed' }) }
    const timer = setTimeout(() => { try { child.kill() } catch { /* gone */ } ; finish({ code: null, error: 'timeout' }) }, o.timeoutMs ?? LIST_MS)
    if (o.signal?.aborted) onAbort()
    else o.signal?.addEventListener('abort', onAbort, { once: true })
    child.stdout!.on('data', (b: Buffer) => out.push(b))
    child.stderr!.on('data', (b: Buffer) => { err = (err + b.toString('utf8')).slice(-4000) })
    child.stdin!.on('error', () => { /* it may exit first */ })
    child.stdin!.end(o.input ?? '')
    child.on('error', e => finish({ code: null, error: (e as NodeJS.ErrnoException).code ?? e.message }))
    child.on('close', code => finish({ code, error: null }))
  })
}

/** The distros on this computer (`wsl.exe -l -v`), and why none can be used. Never throws. */
export async function listDistros(): Promise<DistroList> {
  const r = await runWsl(['-l', '-v'])
  if (r.error === 'ENOENT') return { distros: [], problem: WSL_MISSING }
  const distros = r.code === 0 ? parseDistros(r.stdout) : []
  if (r.error || r.code !== 0) return { distros, problem: distros.length ? null : r.error === 'timeout' ? 'wsl.exe didn’t answer in time.' : NO_DISTRO }
  return { distros, problem: distros.some(d => d.version === 2) ? null : NO_DISTRO }
}

/** A distro's line in the picker: its name, and "needs WSL2" for a WSL1 one. */
export function distroLabel(d: Distro): string {
  return `${d.name}${d.isDefault ? ' (default)' : ''}${d.version === 2 ? '' : ` · ${NEEDS_WSL2}`}`
}

// ---- paths on both sides -----------------------------------------------------------------------

/**
 * Where the distro's files are on the Windows side: \\wsl.localhost\<distro> (A56). Tests only:
 * MARKOS_WSL_UNC names a folder that stands in for it (the stand-in maps Linux paths there).
 */
export function uncRoot(distro: string, env: Record<string, string | undefined> = process.env): string {
  if (!DISTRO_NAME.test(distro)) throw new WslUnavailable(`“${distro.slice(0, 40)}” isn’t a WSL distro name.`)
  if (env.MARKOS_WSL_UNC) {
    if (!env.VITEST) throw new Error('MARKOS_WSL_UNC is for tests only')
    return env.MARKOS_WSL_UNC
  }
  return `\\\\wsl.localhost\\${distro}`
}

/** A Linux path's place on the Windows side (\\wsl.localhost\<distro>\home\…). Pure. */
export function uncPath(distro: string, linuxPath: string, env: Record<string, string | undefined> = process.env): string {
  if (!linuxPath.startsWith('/')) throw new Error('A path inside WSL is an absolute Linux path.')
  const parts = linuxPath.split('/').filter(Boolean)
  const root = uncRoot(distro, env)
  if (env.MARKOS_WSL_UNC) return path.join(/*turbopackIgnore: true*/ root, ...parts)
  return [root, ...parts].join('\\')
}

/**
 * The Linux path of a path MarkOS holds on the Windows side: inside the distro
 * (\\wsl.localhost\<distro>\… or the older \\wsl$\<distro>\…) or on a Windows drive (/mnt/c/…,
 * for your repo, read once by the copy's clone). Anything else can't be reached from WSL.
 */
export function toLinux(distro: string, hostPath: string, env: Record<string, string | undefined> = process.env): string {
  const root = uncRoot(distro, env)
  if (env.MARKOS_WSL_UNC) {
    const rel = path.relative(root, hostPath)
    if (rel === '') return '/'
    if (!rel.startsWith('..') && !path.isAbsolute(rel)) return `/${rel.split(path.sep).join('/')}`
  } else {
    const lower = hostPath.toLowerCase()
    for (const head of [`\\\\wsl.localhost\\${distro}`, `\\\\wsl$\\${distro}`]) {
      const h = head.toLowerCase()
      if (lower === h) return '/'
      if (lower.startsWith(`${h}\\`)) return `/${hostPath.slice(head.length + 1).split('\\').filter(Boolean).join('/')}`
    }
  }
  const drive = /^([A-Za-z]):[\\/](.*)$/.exec(hostPath)
  if (drive) return `/mnt/${drive[1].toLowerCase()}/${drive[2].split(/[\\/]+/).filter(Boolean).join('/')}`.replace(/\/$/, '') || '/'
  // Tests on a Mac or Linux: a folder outside the stand-in's distro is the same path inside it.
  if (env.MARKOS_WSL_UNC && path.posix.isAbsolute(hostPath)) return hostPath
  throw new WslUnavailable(`MarkOS can’t reach ${hostPath} from WSL.`)
}

/** Whether an argument is a path MarkOS holds on the Windows side (a drive or UNC path; in tests, any absolute one). */
function hostAbsolute(a: string, env: Record<string, string | undefined>): boolean {
  return /^[A-Za-z]:[\\/]/.test(a) || a.startsWith('\\\\') || (!!env.MARKOS_WSL_UNC && path.isAbsolute(a))
}

/**
 * One argument for a command inside WSL: a host path becomes its Linux path, whole (`C:\\x`) or
 * after an option's `=` (`--git-dir=…`, `core.hooksPath=…`); anything else is passed as it is.
 */
export function linuxArg(distro: string, a: string, env: Record<string, string | undefined> = process.env): string {
  if (hostAbsolute(a, env)) return toLinux(distro, a, env)
  const eq = /^(--?[A-Za-z][\w.-]*=|[A-Za-z][\w.]*\.[\w.]+=)(.+)$/.exec(a)
  if (eq && hostAbsolute(eq[2], env)) return `${eq[1]}${toLinux(distro, eq[2], env)}`
  return a
}

// ---- the distro MarkOS uses ---------------------------------------------------------------------

export interface WslRoute { distro: string; home: string }

const CHOICE_FILE = 'engineer-wsl.json'
const choiceFile = () => path.join(/*turbopackIgnore: true*/ supportDir(), CHOICE_FILE)

/** The distro picked in Settings → AI Engineer, and its Linux home, or null. */
export function readWslChoice(): WslRoute | null {
  try {
    const c = JSON.parse(fs.readFileSync(choiceFile(), 'utf8')) as Partial<WslRoute>
    if (typeof c.distro === 'string' && DISTRO_NAME.test(c.distro) && typeof c.home === 'string' && /^\/[^\0\n]*$/.test(c.home)) return { distro: c.distro, home: c.home }
  } catch { /* none picked */ }
  return null
}

export function saveWslChoice(c: WslRoute): void {
  if (!DISTRO_NAME.test(c.distro) || !/^\/[^\0\n]*$/.test(c.home)) throw new Error('That isn’t a WSL distro and home folder.')
  fs.mkdirSync(supportDir(), { recursive: true })
  fs.writeFileSync(choiceFile(), JSON.stringify({ distro: c.distro, home: c.home }, null, 2) + '\n')
  forgetWslTools()
}

/** Tests only: send the Engineer's commands through the stand-in wsl.exe on any OS (null: back to normal). */
export function setWslForTests(route: WslRoute | null): void {
  if (!process.env.VITEST) throw new Error('setWslForTests is for tests only')
  seam.__markosWslForTests = route
  forgetWslTools()
}

/** Whether the Engineer's commands go through WSL here: always on Windows (and in tests that ask). */
export function viaWsl(platform: string = process.platform): boolean {
  return platform === 'win32' || (!!process.env.VITEST && !!seam.__markosWslForTests)
}

/**
 * The distro the Engineer's commands run in, or null where they run natively (Mac, Linux). On
 * Windows with no distro picked, WslUnavailable with the line that says where to pick one.
 */
export function wslRoute(platform: string = process.platform): WslRoute | null {
  if (process.env.VITEST && seam.__markosWslForTests) return seam.__markosWslForTests
  if (platform !== 'win32') return null
  const c = readWslChoice()
  if (!c) throw new WslUnavailable(PICK_DISTRO)
  return c
}

/** The Engineer's folder inside the distro (its Linux path). */
export const linuxEngineerRoot = (home: string) => path.posix.join(home, '.local', 'share', 'markos-engineer')

/** A path MarkOS holds, as the Engineer's tools see it: itself natively, its Linux path through WSL. */
export function forTools(hostPath: string): string {
  const r = wslRoute()
  return r ? toLinux(r.distro, hostPath) : hostPath
}

/** `printenv HOME` inside a distro: its default user's Linux home, or null. */
export async function linuxHome(distro: string): Promise<string | null> {
  const r = await runWsl(wslArgv(distro, '/', ['printenv', 'HOME']))
  const home = r.code === 0 ? r.stdout.toString('utf8').trim() : ''
  return /^\/[^\0\n]*$/.test(home) ? home : null
}

// ---- what is installed inside ---------------------------------------------------------------------

export const WSL_TOOLS = ['claude', 'git', 'bwrap', 'node', 'bash', 'setsid', 'timeout', 'npm', 'pnpm', 'yarn', 'bun'] as const
export type WslTool = typeof WSL_TOOLS[number]
export interface WslTools {
  /** Where each tool is, as found on the login PATH (null: not installed, or only the Windows one). */
  paths: Record<WslTool, string | null>
  /** Each found tool's real path (links resolved). */
  real: Partial<Record<WslTool, string>>
  /** `node --version`, or null. */
  nodeVersion: string | null
  /**
   * Review 7b-4, B1: tools the login PATH found only on the Windows side (Windows' own Node and
   * npm, through WSL's Windows PATH). They count as missing: nothing on the Windows side is ever
   * shared with the sandbox, and a Windows program would run outside it.
   */
  windows: WslTool[]
  /** Why where the tools live couldn't be checked (they then count as missing), or null. */
  problem: string | null
}

/**
 * Review 7b-4, B1: whether a Linux path is on the Windows side: /mnt, where WSL mounts your Windows
 * drives by default. A drive mounted elsewhere (wsl.conf's automount root) is caught by its file
 * system instead (WINDOWS_FS, read with `stat -f` in wslTools).
 */
export function onWindowsSide(p: string): boolean {
  return p === '/mnt' || p.startsWith('/mnt/')
}
/** What `stat -f -c %T` calls a Windows drive inside WSL2 (9P), and WSL1's drvfs. */
export const WINDOWS_FS = ['v9fs', '9p', 'drvfs'] as const

/** Said when a tool found inside WSL2 is the Windows one (B1). */
export function windowsToolLine(distro: string, names: string[]): string {
  const list = names.join(', ')
  return `Inside WSL2 (${distro}), ${list} ${names.length === 1 ? 'is' : 'are'} the Windows ${names.length === 1 ? 'one' : 'ones'}. Install ${list} inside WSL2 itself (for example Node and npm inside the distro), not only on Windows.`
}
export const WSL_TOOLS_UNREAD = 'MarkOS couldn’t check where the tools inside WSL2 are, so none of them counts.'

/**
 * The lookup's fixed text (no data in it): each name, passed as an argument, through `command -v`
 * in a login shell, because ~/.local/bin (Claude Code) and nvm's Node are on the login PATH only.
 */
const LOOKUP = 'for n in "$@"; do p=$(command -v -- "$n" 2>/dev/null) && printf "%s\\t%s\\n" "$n" "$p"; done; exit 0'

const toolsCache = globalThis as unknown as { __markosWslTools?: Map<string, { at: number; tools: WslTools }> }
const TOOLS_FOR_MS = 10 * 60_000
export function forgetWslTools(): void { toolsCache.__markosWslTools = new Map() }

/** Claude Code, git, bubblewrap, Node and the package managers inside a distro (cached for 10 minutes). */
export async function wslTools(distro: string): Promise<WslTools> {
  const cache = (toolsCache.__markosWslTools ??= new Map())
  const hit = cache.get(distro)
  if (hit && performance.now() - hit.at < TOOLS_FOR_MS) return hit.tools
  const paths = Object.fromEntries(WSL_TOOLS.map(t => [t, null])) as Record<WslTool, string | null>
  const found = await runWsl(wslArgv(distro, '/', ['/bin/bash', '-lc', LOOKUP, 'markos-which', ...WSL_TOOLS]), { timeoutMs: 30_000 })
  for (const line of found.stdout.toString('utf8').split('\n')) {
    const [name, p] = line.split('\t')
    if ((WSL_TOOLS as readonly string[]).includes(name) && p && /^\/[^\0]*$/.test(p.trim())) paths[name as WslTool] = p.trim()
  }
  const real: Partial<Record<WslTool, string>> = {}
  const have = WSL_TOOLS.filter(t => paths[t])
  if (have.length) {
    const r = await runWsl(wslArgv(distro, '/', ['readlink', '-f', '--', ...have.map(t => paths[t]!)]))
    const lines = r.stdout.toString('utf8').split('\n').map(l => l.trim())
    if (r.code === 0 && lines.filter(Boolean).length === have.length) have.forEach((t, i) => { if (lines[i].startsWith('/')) real[t] = lines[i] })
  }
  // Review 7b-4, B1: a tool found on the Windows side (by its path, its real path, or its file
  // system: `stat -f` follows links) counts as missing. A check that can't be read fails closed.
  const windows: WslTool[] = have.filter(t => onWindowsSide(paths[t]!) || (real[t] !== undefined && onWindowsSide(real[t]!)))
  let problem: string | null = null
  const rest = have.filter(t => !windows.includes(t))
  if (rest.length) {
    const fsr = await runWsl(wslArgv(distro, '/', ['stat', '-f', '-c', '%T', '--', ...rest.map(t => real[t] ?? paths[t]!)]))
    const kinds = fsr.stdout.toString('utf8').split('\n').map(l => l.trim()).filter(Boolean)
    if (fsr.code !== 0 || kinds.length !== rest.length) problem = WSL_TOOLS_UNREAD
    else rest.forEach((t, i) => { if ((WINDOWS_FS as readonly string[]).includes(kinds[i])) windows.push(t) })
  }
  for (const t of problem ? have : windows) { paths[t] = null; delete real[t] }
  let nodeVersion: string | null = null
  if (paths.node) {
    const v = await runWsl(wslArgv(distro, '/', [paths.node, '--version']))
    nodeVersion = v.code === 0 ? v.stdout.toString('utf8').trim().split('\n')[0] || null : null
  }
  const tools: WslTools = { paths, real, nodeVersion, windows: WSL_TOOLS.filter(t => windows.includes(t)), problem }
  cache.set(distro, { at: performance.now(), tools })
  return tools
}

/** The toolchain inside the distro (D94's rule, Linux paths): node's folders and the package managers'. */
export function wslToolchain(t: WslTools, managers: Array<'npm' | 'pnpm' | 'yarn' | 'bun'>): { node: string; readDirs: string[]; path: string } {
  const node = t.real.node ?? t.paths.node
  if (!node) throw new WslUnavailable('Node isn’t installed inside WSL.')
  const dirs = new Set<string>([path.posix.dirname(node)])
  const bins = new Set<string>([path.posix.dirname(t.paths.node ?? node)])
  if (t.paths.node) dirs.add(path.posix.dirname(t.paths.node))
  for (const m of managers) {
    const found = t.paths[m]
    if (!found) continue
    const real = t.real[m] ?? found
    dirs.add(path.posix.dirname(found)); dirs.add(path.posix.dirname(real)); dirs.add(packageDirPosix(real))
    bins.add(path.posix.dirname(found))
  }
  return { node, readDirs: [...dirs], path: [...bins, '/usr/local/bin', '/usr/bin', '/bin'].join(':') }
}

/** toolchain.ts's packageDirOf, for Linux paths on any OS. */
function packageDirPosix(binary: string): string {
  const parts = binary.split('/')
  const at = parts.lastIndexOf('node_modules')
  if (at >= 0 && at + 1 < parts.length - 1) {
    const scoped = parts[at + 1].startsWith('@') && at + 2 < parts.length - 1
    return parts.slice(0, at + (scoped ? 3 : 2)).join('/') || '/'
  }
  return path.posix.dirname(binary)
}

// ---- free space, and removal, inside the distro (D116) -------------------------------------------

/** `df -Pk` output (POSIX format, one line per file system): the available bytes, or null. Pure. */
export function parseDfAvailable(text: string): number | null {
  const lines = text.split(/\r?\n/).filter(l => l.trim())
  if (lines.length < 2) return null
  const f = lines[lines.length - 1].trim().split(/\s+/)
  // Review 7b-4, N5: Available is the field before Capacity ("5%"), counted from the left of that,
  // so a mount point holding a space can't shift it.
  const cap = f.findIndex((x, i) => i >= 4 && /^\d+%$/.test(x))
  const kb = cap > 0 && /^\d+$/.test(f[cap - 1]) ? Number(f[cap - 1]) : NaN
  return Number.isFinite(kb) && kb >= 0 ? kb * 1024 : null
}

/** Bytes free on the distro's disk under a Linux path (`df -Pk`), or null when it can't be read. */
export async function wslFreeBytes(distro: string, linuxPath: string): Promise<number | null> {
  const r = await runWsl(wslArgv(distro, '/', ['df', '-Pk', '--', linuxPath]))
  return r.code === 0 ? parseDfAvailable(r.stdout.toString('utf8')) : null
}

// ---- the Windows drive under the distro's disk (review 7b-4, S2) ----------------------------------

/** Where Windows lists each WSL distro and the folder its disk file lives in (BasePath). */
export const LXSS_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss'

/**
 * `reg query <LXSS_KEY> /s`, read (pure): the root of the Windows drive holding `distro`'s disk
 * ("C:\\"), from the BasePath of the key whose DistributionName is that distro; null when it isn't
 * there or isn't on a drive. A `\\?\` prefix is allowed.
 */
export function parseLxssDrive(text: string, distro: string): string | null {
  for (const block of text.split(/\r?\n(?=HKEY_)/)) {
    const name = /^\s+DistributionName\s+REG_\w+\s+(.+?)\s*$/m.exec(block)?.[1]
    if (!name || name.toLowerCase() !== distro.toLowerCase()) continue
    const base = /^\s+BasePath\s+REG_\w+\s+(.+?)\s*$/m.exec(block)?.[1] ?? ''
    const d = /^(?:\\\\\?\\)?([A-Za-z]):\\/.exec(base)?.[1]
    return d ? `${d.toUpperCase()}:\\` : null
  }
  return null
}

const winDisk = globalThis as unknown as { __markosWindowsDiskForTests?: { reg: string | null; free: Record<string, number | null> } | null }

/** Tests only: what `reg query` prints (null: it fails) and each drive's free bytes (null: unreadable). Throws outside the test runner. */
export function setWindowsDiskForTests(v: { reg: string | null; free: Record<string, number | null> } | null): void {
  if (!process.env.VITEST) throw new Error('setWindowsDiskForTests is for tests only')
  winDisk.__markosWindowsDiskForTests = v
}

/**
 * Bytes free on the Windows drive that holds the distro's disk file (it grows as the distro fills,
 * so `df` inside reads the file's own large limit, not the drive's space). The drive comes from the
 * Lxss key's BasePath (reg.exe, by its System32 path, no shell), else %LOCALAPPDATA%'s drive (where
 * WSL keeps distros by default); its space from statfs. Null when it can't be read; 'not windows'
 * when MarkOS isn't on Windows (the tests' stand-in on a Mac or Linux).
 */
export async function windowsDriveFree(distro: string, env: Record<string, string | undefined> = process.env): Promise<number | null | 'not windows'> {
  const seamed = env.VITEST ? winDisk.__markosWindowsDiskForTests : null
  if (!seamed && process.platform !== 'win32') return 'not windows'
  let text: string | null
  if (seamed) text = seamed.reg
  else {
    text = await new Promise<string | null>(resolve => {
      execFile(systemExe('reg.exe', env), ['query', LXSS_KEY, '/s'], { timeout: 15_000, windowsHide: true, encoding: 'utf8', env: wslSpawnEnv(env) as NodeJS.ProcessEnv }, (err, out) => resolve(err ? null : String(out)))
    })
  }
  const fallback = /^([A-Za-z]):[\\/]/.exec(env.LOCALAPPDATA ?? '')?.[1]
  const drive = (text !== null ? parseLxssDrive(text, distro) : null) ?? (fallback ? `${fallback.toUpperCase()}:\\` : null)
  if (!drive) return null
  if (seamed) return seamed.free[drive] ?? null
  try {
    const st = await fs.promises.statfs(drive)
    const free = Number(st.bavail) * Number(st.bsize)
    return Number.isFinite(free) ? free : null
  } catch { return null }
}

/**
 * Review 7b-4, S7 and N4: removeCopy's checks and its `rm`, as one fixed text run by `sh -c` inside
 * the distro (no data in it: the root and the two folders come as its arguments), so a removal is a
 * single async wsl.exe call that never holds up MarkOS's server. Each folder must be a plain folder
 * (stat, which never follows a link) whose real path is exactly <real root>/<under>/<its name>; one
 * is "already gone" only when the distro says nothing is there. Every check passes before `rm` runs.
 * Exit 0: removed (or already gone); anything else: nothing was removed by it.
 */
export const REMOVE_SH = `set -u
root=$(realpath -e -- "$1") || exit 3
check() {
  if [ ! -e "$1" ] && [ ! -L "$1" ]; then return 10; fi
  [ "$(stat -c %F -- "$1")" = directory ] || return 1
  real=$(realpath -e -- "$1") || return 1
  [ "$real" = "$root/$2/\${1##*/}" ] || return 1
  return 0
}
check "$2" "$3"; a=$?
if [ "$a" -ne 0 ] && [ "$a" -ne 10 ]; then exit 4; fi
check "$4" "$5"; b=$?
if [ "$b" -ne 0 ] && [ "$b" -ne 10 ]; then exit 4; fi
if [ "$a" -eq 0 ]; then rm -rf --one-file-system -- "$2" || exit 5; fi
if [ "$b" -eq 0 ]; then rm -rf --one-file-system -- "$4" || exit 5; fi
exit 0`
/** How long one removal may take inside the distro (a large node_modules, a distro that has to start). */
export const REMOVE_MS = 10 * 60_000

/**
 * removeCopy inside the distro (D116; review 7b-4, S7): REMOVE_SH with the root, the work tree and
 * the git folder. True when both are gone; false (nothing trusted) on any failed check, error or
 * timeout.
 */
export async function wslRemoveFolders(distro: string, linuxRoot: string, work: string, gitDir: string): Promise<boolean> {
  const r = await runWsl(wslArgv(distro, '/', ['/bin/sh', '-c', REMOVE_SH, 'markos-remove', linuxRoot, work, 'work', gitDir, 'git']), { timeoutMs: REMOVE_MS })
  return r.error === null && r.code === 0
}
