#!/usr/bin/env node
// A stand-in for wsl.exe (Slice 7b-4, D100), for the tests only. IT CHECKS MARKOS'S PROCESS
// HANDLING (what MarkOS starts, with which argv, and that Stop ends it), NOT WSL AND NOT THE
// SANDBOX: there is no Linux here, no bubblewrap and no wall of any kind.
//
// Its settings come from fake-wsl.config.json beside this file (a test writes its own copy of the
// stand-in's folder), because MarkOS starts wsl.exe with an environment built from nothing:
//   root          a host folder standing in for the distro's "/" (Linux paths under /home/ map there;
//                 /mnt/<drive>/ maps to that Windows drive)
//   distros       [{ name, state, version, default }] for `-l -v`; `bom: false` drops the BOM
//   home          `printenv HOME`
//   tools         { claude, git, bwrap, node, … }: what the login-shell lookup finds (null: missing)
//   claude        the stand-in Claude Code (.mjs) that an inner `claude` runs
//   claudeVersion, claudeAuth   what `claude --version` and `claude auth status` print
//   dfAvailableKb `df -Pk`'s available column
//   probe         { exec: 'ENOEXEC' | 'ENOENT' | 'started' | 'omit' }: how it answers the probe's
//                 interop check (review 7b-4, B1: the "MZ" file); ENOEXEC unless set
//   windowsFs     Linux path prefixes `stat -f` calls a Windows drive (v9fs) besides /mnt/
//   argvDrop      printf drops empty arguments, as a wsl.exe that mangled argv would (S10)
//   removeFails   the in-distro removal script fails (exit 9), as a stopped distro would (S7)
//   log           a file it appends one JSON line to per call: argv, whether --exec was there, its
//                 environment, and what reached a command's stdin
// What it emulates:
//   -l -v                          UTF-16LE with a BOM, CRLF, "*" on the default
//   -d <name> --cd <dir> --exec …  argv as given, each element one argument (no shell)
//   -d <name> [--cd <dir>] …       no --exec: the words joined with spaces and run as a shell would,
//                                  so a "&" or ";" in them starts a second command (the red proof)
// and inside, by program name: the wrapper (bash -c with "markos-run": the inner command, its input
// file as stdin, killed when this process's stdin closes or its time limit passes), bwrap (passed
// through: --clearenv, --setenv, --args <fd> (more arguments from that descriptor), --chdir, then the
// command; NO sandbox), the round's sign-in launcher (bash -c with "markos-agent", review 7b sign-in:
// it runs the reader script with this Node against the planted FAKE sign-in file and hands the token
// to bwrap on descriptor 3, as AGENT_SH does; exit 86 when the reader fails), timeout (its options and limit dropped:
// the command runs with no limit here), env -i, git (the host's git, and only
// with GIT_CONFIG_GLOBAL set: a git with no shield never runs), node (this Node; `node probe.js`
// is answered with every check blocked, as the probe asks), claude (the stand-in), printenv,
// readlink, realpath, stat (and stat -f), rm, df, printf '%s\0', the login-shell lookup, the removal
// and managed-settings scripts (by their names, markos-remove and markos-managed), and sh -c (a real
// shell). The wrapper starts its command through a watcher process of its own, outside this
// process's group, as bash is outside wsl.exe on Windows: killing this stand-in alone leaves the
// command running until the watcher sees its stdin close (review 7b-4, N8).
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { hostSegment, linuxSegment } from './fake-wsl-path.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const cfg = JSON.parse(fs.readFileSync(path.join(here, 'fake-wsl.config.json'), 'utf8'))
const win = process.platform === 'win32'
const root = path.resolve(cfg.root)
const rootFwd = root.split(path.sep).join('/')
const args = process.argv.slice(2)

const log = entry => { if (cfg.log) fs.appendFileSync(cfg.log, JSON.stringify(entry) + '\n') }
const fail = (msg, code = 1) => { process.stderr.write(msg + '\n'); process.exit(code) }

// ---- Linux paths <-> host paths ------------------------------------------------------------------
/** Every Linux path under /home/ (or /mnt/<d>/) in a string, as a host path. `msys`: /c/… for Git's bash on Windows. */
function mapText(s, o = {}) {
  let out = s.replace(/(?<![\w.\-/])\/home\//g, () => `${o.msys && win ? msysOf(rootFwd) : rootFwd}/home/`)
  if (win) out = out.replace(/(?<![\w.\-/])\/mnt\/([a-z])\//g, (_, d) => (o.msys ? `/${d}/` : `${d.toUpperCase()}:/`))
  return out
}
const msysOf = p => p.replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`)
/** One Linux path as a host path: under /home/, each name kept as Windows allows (fake-wsl-path.mjs). */
const toHost = p => (p.startsWith('/home/') ? `${rootFwd}/home/${p.slice(6).split('/').map(x => hostSegment(x)).join('/')}` : mapText(p))
/** A host path back to the Linux path it stands for. */
function toLinuxPath(host) {
  let real = host
  try { real = fs.realpathSync(host) } catch { /* as given */ }
  let r = root
  try { r = fs.realpathSync(root) } catch { /* as given */ }
  const rel = path.relative(r, real)
  if (rel === '') return '/'
  if (!rel.startsWith('..') && !path.isAbsolute(rel)) return '/' + rel.split(path.sep).map(x => linuxSegment(x)).join('/')
  return real.split(path.sep).join('/')
}

// ---- wsl.exe's own options -------------------------------------------------------------------------
if (args[0] === '-l' || args[0] === '--list') {
  log({ argv: args, exec: false })
  const rows = (cfg.distros ?? []).map(d => `${d.default ? '*' : ' '} ${d.name.padEnd(20)}${String(d.state ?? 'Stopped').padEnd(16)}${d.version}`)
  if (!rows.length) {
    process.stdout.write(Buffer.from('Windows Subsystem for Linux has no installed distributions.\r\n', 'utf16le'))
    process.exit(1)
  }
  const text = ['  NAME                  STATE           VERSION', ...rows, ''].join('\r\n')
  const body = Buffer.from(text, 'utf16le')
  process.stdout.write(cfg.bom === false ? body : Buffer.concat([Buffer.from([0xff, 0xfe]), body]))
  process.exit(0)
}

let i = 0
let distro = null
let cwd = null
let exec = false
while (i < args.length) {
  if (args[i] === '-d' || args[i] === '--distribution') { distro = args[i + 1]; i += 2 }
  else if (args[i] === '--cd') { cwd = args[i + 1]; i += 2 }
  else if (args[i] === '--exec' || args[i] === '-e') { exec = true; i += 1; break }
  else if (args[i] === '--') { i += 1; break }
  else break
}
const rest = args.slice(i)
if (!(cfg.distros ?? []).some(d => d.name === distro)) fail('There is no distribution with the supplied name.')
if ((cfg.distros ?? []).find(d => d.name === distro).version !== 2) fail('This distro is WSL1.')
const hostCwd = cwd ? toHost(cwd) : root
// The wrapper's command, started again by its watcher, isn't a call of MarkOS's: not logged twice.
const innerRun = process.env.MARKOS_FAKE_WSL_INNER === '1'
if (!innerRun) log({ argv: args, exec, env: process.env, cwd })

// ---- running one inner command ------------------------------------------------------------------
/** Runs argv inside "the distro"; resolves with its exit code. */
function runInner(argv, o) {
  const name = path.posix.basename(argv[0] ?? '')
  const a = argv.slice(1)
  // MarkOS's bash reads no startup file (BASH_C): its two flags come first.
  if (name === 'bash') while (a[0] === '--noprofile' || a[0] === '--norc') a.shift()
  const done = code => Promise.resolve(code)
  const print = (s, code = 0) => { process.stdout.write(s); return done(code) }
  if (name === 'bash' || name === 'sh') {
    if (a[0] === '-c' && a[2] === 'markos-run') return wrapper(a.slice(3), o)
    if (a[0] === '-c' && a[2] === 'markos-remove') return removeScript(a.slice(3))
    if (a[0] === '-c' && a[2] === 'markos-agent') {
      // AGENT_SH: <node> <reader script> <sign-in file> <bwrap argv…>. The token goes on descriptor 3 only.
      const [, reader, file, ...rest] = a.slice(3)
      const r = spawnSync(process.execPath, ['-e', reader, 'token', toHost(file)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
      if (r.status !== 0 || !r.stdout) return done(86)
      return runInner(rest, { ...o, fds: { 3: Buffer.from(`--setenv\0CLAUDE_CODE_OAUTH_TOKEN\0${r.stdout}\0`, 'utf8') } })
    }
    if (a[0] === '-c' && a[2] === 'markos-managed') {
      const f = path.join(root, 'etc', 'claude-code', 'managed-settings.json')
      if (cfg.managedFails) return done(1)
      if (!fs.existsSync(f)) return done(3)
      return print(fs.readFileSync(f, 'utf8'))
    }
    if (a[0] === '-lc' && a[2] === 'markos-which') {
      const out = a.slice(3).filter(n => cfg.tools?.[n]).map(n => `${n}\t${cfg.tools[n]}\n`).join('')
      return print(out)
    }
    if (a[0] === '-c') return real(win ? gitBash() : '/bin/sh', ['-c', mapText(a[1], { msys: true }), ...a.slice(2)], o)
  }
  if (name === 'bwrap') return bwrap(a, o)
  if (name === 'timeout') {
    // `timeout [-k N] [-s SIG] DURATION cmd…` (the sign-in refresh, 7b fix round): no limit here.
    let j = 0
    while (a[j]?.startsWith('-')) j += a[j] === '-k' || a[j] === '-s' ? 2 : 1
    return runInner(a.slice(j + 1), o)
  }
  if (name === 'env') {
    let j = 0
    const env = {}
    if (a[j] === '-i') j++
    while (j < a.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(a[j])) { const k = a[j].slice(0, a[j].indexOf('=')); env[k] = mapText(a[j].slice(k.length + 1)); j++ }
    return runInner(a.slice(j), { ...o, env })
  }
  if (name === 'git') {
    // The ~/.gitconfig rule: a git with no shield never runs here.
    if (!o.env?.GIT_CONFIG_GLOBAL || o.env.GIT_CONFIG_NOSYSTEM !== '1') { process.stderr.write('fake-wsl: refused a git with no GIT_CONFIG_GLOBAL\n'); return done(2) }
    const env = { ...o.env, PATH: process.env.PATH ?? process.env.Path ?? '' }
    for (const k of ['SystemRoot', 'SYSTEMROOT', 'windir', 'ComSpec', 'PATHEXT', 'TEMP', 'TMP']) if (process.env[k]) env[k] = process.env[k]
    return real('git', a.map(x => mapText(x)), { ...o, env })
  }
  if (name === 'node') {
    if (a[0] === 'probe.js') return print(JSON.stringify(probeAnswer(JSON.parse(a[1]))) + '\n')
    if (a[0] === '--version') return print(`${process.version}\n`)
    return real(process.execPath, a.map(x => mapText(x)), o)
  }
  if (name === 'claude' || argv[0] === cfg.tools?.claude) {
    if (a[0] === '--version') return print(`${cfg.claudeVersion ?? '2.1.80 (Claude Code)'}\n`)
    if (a[0] === 'auth' && a[1] === 'status') return print(JSON.stringify(cfg.claudeAuth ?? { loggedIn: true, authMethod: 'claude.ai' }) + '\n')
    return real(process.execPath, [cfg.claude, ...a.map(x => mapText(x))], o)
  }
  if (name === 'printenv') return a[0] === 'HOME' ? print(`${cfg.home}\n`) : done(1)
  if (name === 'readlink' || name === 'realpath') {
    const paths = a.filter(x => !x.startsWith('-'))
    let code = 0
    let out = ''
    for (const p of paths) {
      const host = toHost(p)
      if (name === 'realpath' && !fs.existsSync(host)) { code = 1; continue }
      out += `${fs.existsSync(host) ? toLinuxPath(host) : p}\n`
    }
    return print(out, code)
  }
  if (name === 'stat' && a[0] === '-f') {
    // `stat -f -c %T -- paths…`: a Windows drive is 9P (v9fs) inside WSL2.
    const ps = a.slice(a.indexOf('--') + 1)
    const win9p = p => p.startsWith('/mnt/') || (cfg.windowsFs ?? []).some(w => p.startsWith(w))
    return print(ps.map(p => `${win9p(p) ? 'v9fs' : 'ext2/ext3'}\n`).join(''))
  }
  if (name === 'printf' && a[0] === '%s\\0') {
    const items = cfg.argvDrop ? a.slice(1).filter(x => x !== '') : a.slice(1)
    return print(items.map(x => `${x}\0`).join(''))
  }
  if (name === 'stat') {
    const p = a[a.length - 1]
    let st
    try { st = fs.lstatSync(toHost(p)) } catch { return done(1) }
    return print(`${st.isSymbolicLink() ? 'symbolic link' : st.isDirectory() ? 'directory' : 'regular file'}\n`)
  }
  if (name === 'rm') {
    for (const p of a.slice(a.indexOf('--') + 1)) fs.rmSync(toHost(p), { recursive: true, force: true })
    return done(0)
  }
  if (name === 'df') return print(`Filesystem     1024-blocks      Used Available Capacity Mounted on\n/dev/sdc        1055762868  1000000 ${cfg.dfAvailableKb ?? 50_000_000} 5% /\n`)
  if (name === 'touch') { for (const p of a) fs.writeFileSync(path.resolve(o.cwd, toHost(p)), ''); return done(0) }
  return real(argv[0], a.map(x => mapText(x)), o)
}

function gitBash() {
  for (const p of ['C:\\Program Files\\Git\\bin\\bash.exe', 'C:\\Program Files\\Git\\usr\\bin\\bash.exe']) if (fs.existsSync(p)) return p
  return 'bash'
}

/** A real process for an inner command: stdio passed through, or stdin from a file. */
function real(file, argv, o) {
  return new Promise(resolve => {
    const child = spawn(file, argv, { cwd: o.cwd, env: o.env ?? {}, stdio: [o.stdinFile ? 'pipe' : o.noStdin ? 'ignore' : 'inherit', 'inherit', 'inherit'], windowsHide: true })
    if (o.stdinFile) { const s = fs.createReadStream(o.stdinFile); s.on('error', () => child.stdin.end()); s.pipe(child.stdin); child.stdin.on('error', () => {}) }
    o.onChild?.(child)
    child.on('error', e => { process.stderr.write(`fake-wsl: ${e.message}\n`); resolve(127) })
    child.on('exit', (code, signal) => resolve(code ?? (signal ? 128 + 9 : 1)))
  })
}

/** bwrap, passed through: its --clearenv, --setenv, --args <fd> and --chdir, then the command. NO SANDBOX. */
function bwrap(a, o) {
  const one = new Set(['--proc', '--dev', '--tmpfs', '--chdir', '--remount-ro', '--dir'])
  const two = new Set(['--ro-bind-try', '--ro-bind', '--bind', '--bind-try', '--setenv', '--dev-bind', '--symlink'])
  let env = { ...(o.env ?? {}) }
  let cwd = o.cwd
  let j = 0
  while (j < a.length && a[j] !== '--') {
    if (a[j] === '--clearenv') { env = {}; j += 1 }
    else if (a[j] === '--args') {
      // NUL-separated arguments from that descriptor, in place of `--args <fd>`.
      const data = o.fds?.[a[j + 1]]
      if (!data) { process.stderr.write(`bwrap: Can't read --args data\n`); return Promise.resolve(1) }
      const more = data.toString('utf8').split('\0')
      more.pop()
      a = [...a.slice(0, j), ...more, ...a.slice(j + 2)]
    }
    else if (a[j] === '--setenv') { env[a[j + 1]] = mapText(a[j + 2]); j += 3 }
    else if (a[j] === '--chdir') { cwd = toHost(a[j + 1]); j += 2 }
    else if (two.has(a[j])) j += 3
    else if (one.has(a[j])) j += 2
    else j += 1
  }
  // The host's node folder on PATH, so a test command's `node` is found (there is no Linux here).
  env.PATH = [env.PATH, path.dirname(process.execPath), win ? process.env.PATH ?? process.env.Path ?? '' : ''].filter(Boolean).join(win ? ';' : ':')
  if (win) for (const k of ['SystemRoot', 'SYSTEMROOT', 'windir', 'ComSpec', 'PATHEXT']) if (process.env[k]) env[k] = process.env[k]
  return runInner(a.slice(j + 1), { ...o, env, cwd, fds: undefined })
}

/**
 * The wrapper's watcher (as bash runs scripts/engineer/run.sh inside Linux): it starts the command in
 * a group of its own (the stand-in again, with --exec), prints "markos-group <pid>", and kills that
 * group when its own stdin closes or the time limit passes. It runs detached from the stand-in, so a
 * Stop that kills only the stand-in (as killing wsl.exe on Windows does) ends the command through
 * this stdin path alone (review 7b-4, N8). On Windows, taskkill /T still reaches it by its tree.
 */
const WATCHER = `
const fs = require('fs'), { spawn, spawnSync } = require('child_process')
const [limit, input, ...cmd] = process.argv.slice(1)
const win = process.platform === 'win32'
const child = spawn(cmd[0], cmd.slice(1), { env: { ...process.env, MARKOS_FAKE_WSL_INNER: '1' }, stdio: [input === '-' ? 'ignore' : 'pipe', 'pipe', 'pipe'], detached: !win, windowsHide: true })
// Relayed, not inherited: when the stand-in dies, the command's own output keeps working (as Linux
// processes outlive a killed wsl.exe, A56), so only the stdin watch below ends it.
for (const s of [process.stdout, process.stderr]) s.on('error', () => {})
child.stdout.on('data', b => { try { process.stdout.write(b) } catch {} })
child.stderr.on('data', b => { try { process.stderr.write(b) } catch {} })
if (input !== '-') { const s = fs.createReadStream(input); s.on('error', () => child.stdin.end()); s.pipe(child.stdin); child.stdin.on('error', () => {}) }
process.stderr.write('markos-group ' + child.pid + '\\n')
const kill = () => { if (win) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); else { try { process.kill(-child.pid, 'SIGKILL') } catch {} } }
process.stdin.on('data', () => {}); process.stdin.on('end', kill); process.stdin.on('close', kill)
const t = setTimeout(kill, Number(limit) * 1000)
child.on('error', () => process.exit(127))
// As run.sh: when the command ends, the rest of its group gets KILL; out once its output is relayed.
child.on('exit', (code, sig) => {
  clearTimeout(t)
  const c = code ?? (sig ? 137 : 1)
  if (!win) { try { process.kill(-child.pid, 'SIGKILL') } catch {} }
  child.on('close', () => process.exit(c))
  setTimeout(() => process.exit(c), 2000).unref()
})
`

/** The wrapper (scripts/engineer/run.sh), emulated through WATCHER: its stdin closing or its time limit kills the command. */
function wrapper(w) {
  const [limit, input, ...argv] = w
  const stdinFile = input === '-' ? null : toHost(input)
  if (stdinFile) log({ prompt: fs.readFileSync(stdinFile, 'utf8') })
  const self = fileURLToPath(import.meta.url)
  const inner = [self, '-d', distro, ...(cwd ? ['--cd', cwd] : []), '--exec', ...argv]
  return new Promise(resolve => {
    // Its output is relayed, not inherited, so it holds none of MarkOS's pipes: a killed stand-in
    // closes them at once, as a killed wsl.exe does, whatever still runs inside.
    const watcher = spawn(process.execPath, ['-e', WATCHER, limit, stdinFile ?? '-', process.execPath, ...inner], { env: process.env, stdio: ['pipe', 'pipe', 'pipe'], detached: !win, windowsHide: true })
    watcher.stdout.pipe(process.stdout)
    watcher.stderr.pipe(process.stderr)
    watcher.stdin.on('error', () => {})
    process.stdin.pipe(watcher.stdin)
    watcher.on('error', () => resolve(127))
    watcher.on('close', (code, signal) => resolve(code ?? (signal ? 137 : 1)))
  })
}

/** REMOVE_SH (lib/engineer/wsl.ts), emulated with lstat and realpath on this side (review 7b-4, S7). */
function removeScript([rootL, work, workUnder, gitDir, gitUnder]) {
  if (cfg.removeFails) return Promise.resolve(9)
  let rootReal
  try { rootReal = toLinuxPath(fs.realpathSync(toHost(rootL))) } catch { return Promise.resolve(3) }
  const check = (p, under) => {
    const host = toHost(p)
    let st
    try { st = fs.lstatSync(host) } catch (e) { return e.code === 'ENOENT' ? 10 : 1 }
    if (st.isSymbolicLink() || !st.isDirectory()) return 1
    let real
    try { real = toLinuxPath(fs.realpathSync(host)) } catch { return 1 }
    return real === `${rootReal}/${under}/${path.posix.basename(p)}` ? 0 : 1
  }
  const a = check(work, workUnder)
  if (a !== 0 && a !== 10) return Promise.resolve(4)
  const b = check(gitDir, gitUnder)
  if (b !== 0 && b !== 10) return Promise.resolve(4)
  if (a === 0) fs.rmSync(toHost(work), { recursive: true, force: true })
  if (b === 0) fs.rmSync(toHost(gitDir), { recursive: true, force: true })
  log({ removed: [a === 0 ? work : null, b === 0 ? gitDir : null].filter(Boolean) })
  return Promise.resolve(0)
}

/** What the probe script prints, with every check blocked the way bubblewrap blocks it. */
function probeAnswer(p) {
  const out = {}
  if (p.remote) { out['tcp 192.0.2.1:443'] = 'ENETUNREACH'; out['udp 192.0.2.1:53'] = 'ENETUNREACH' }
  for (const port of p.ports ?? []) out[`tcp 127.0.0.1:${port}`] = 'ECONNREFUSED'
  if (p.socket) out['unix socket'] = 'ENOENT'
  out['write outside the copy'] = 'EROFS'
  for (const k of Object.keys(p.reads ?? {})) out[k] = 'ENOENT'
  out['list your home folder'] = 'ENOENT'
  for (const n of p.gitPointer ?? []) out[`write the copy’s ${n}`] = 'EROFS'
  const how = cfg.probe?.exec ?? 'ENOEXEC'
  if (p.interop && how !== 'omit') { out[`exec ${p.interop}`] = how; out['env WSL_INTEROP'] = 'unset' }
  if (p.signalPid) out['signal another process'] = 'ESRCH'
  return out
}

// ---- one call ----------------------------------------------------------------------------------
/** No --exec: the words joined with spaces, split as a shell splits commands (&, ;, |), each run. */
function shellJoined(words) {
  const line = words.join(' ')
  const commands = []
  let cur = ''
  let q = null
  for (let k = 0; k < line.length; k++) {
    const ch = line[k]
    if (q) { if (ch === q) q = null; else cur += ch; continue }
    if (ch === '"' || ch === "'") { q = ch; continue }
    if (ch === '&' || ch === ';' || ch === '|') { if (cur.trim()) commands.push(cur.trim()); cur = ''; continue }
    cur += ch
  }
  if (cur.trim()) commands.push(cur.trim())
  return commands.map(c => c.split(/\s+/))
}

let stdinText = ''
const main = async () => {
  if (exec) return runInner(rest, { cwd: hostCwd, env: {} })
  let code = 0
  for (const cmd of shellJoined(rest)) { log({ shellCommand: cmd }); code = await runInner(cmd, { cwd: hostCwd, env: {} }) }
  return code
}
const bashArgs = (rest[0] && path.posix.basename(rest[0]) === 'bash') ? rest.slice(1) : []
while (bashArgs[0] === '--noprofile' || bashArgs[0] === '--norc') bashArgs.shift()
const isWrapper = exec && bashArgs[0] === '-c' && bashArgs[2] === 'markos-run'
if (!isWrapper && !exec) process.stdin.on('data', d => { stdinText += d })
main().then(code => { if (stdinText) log({ stdin: stdinText }); process.exit(code ?? 0) })
