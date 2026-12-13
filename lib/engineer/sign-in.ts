import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import { credentialsPath } from './sandbox-linux'
import { runWsl, wslArgv, type WslRoute } from './wsl'

// Review 7b sign-in, B1 (coordinator's decision, 13 Dec 2026): the Keychain stays closed inside the
// sandbox, and Claude Code's sign-in reaches the round another way. MarkOS's server reads Claude
// Code's own sign-in store, OUTSIDE the sandbox, and keeps exactly two fields of it:
// `claudeAiOauth.accessToken` (a short-lived token, hours) and `claudeAiOauth.expiresAt`. Never the
// refresh token, never another service's token. The whole record is held only long enough to pick
// those two fields, and is never logged, stored or put in an error.
// - Mac: `security find-generic-password -s "Claude Code-credentials" -w` (the login Keychain);
// - Linux: <HOME>/.claude/.credentials.json (HOME: the one the outside refresh call gets);
// - WSL2: the same file inside the distro, read by the distro's node, outside bubblewrap. The token
//   never crosses to the Windows side: Windows reads only `expiresAt` (SIGN_IN_JS 'expiry'), and the
//   round's own launcher inside the distro (AGENT_SH) reads the token just before bubblewrap starts.
// The token then goes ONLY into the environment of the one Claude Code process of the round
// (./runner.ts): on a Mac sandbox-exec's environment, which it passes to Claude Code; under
// bubblewrap a pipe (`--args <fd>`, ./sandbox-linux.ts). Never any argv, never the install or test
// phases, never git, never the refresh call (which must renew the store itself).
// The store's format isn't documented: any other shape, a missing field, or a failed read fails
// closed with SIGN_IN_UNREADABLE, which names no value.

/** The variable the round's Claude Code reads its sign-in from (shown by hand with 2.1.302). */
export const SIGN_IN_VAR = 'CLAUDE_CODE_OAUTH_TOKEN'
/** The Keychain item Claude Code keeps its sign-in in, on a Mac. */
export const KEYCHAIN_SERVICE = 'Claude Code-credentials'
export const SECURITY = '/usr/bin/security'
/** `security`'s argv: print that item's secret (the JSON record) on stdout. */
export const SECURITY_ARGS: readonly string[] = ['find-generic-password', '-s', KEYCHAIN_SERVICE, '-w']

export const SIGN_IN_UNREADABLE = 'MarkOS couldn’t read Claude Code’s sign-in. Run `claude` once in Terminal, then Try again.'
export const SIGN_IN_TOO_SHORT = 'Claude Code’s sign-in runs out in under 5 minutes and MarkOS couldn’t renew it, so the round didn’t start (it would end mid-round). Run `claude` once in Terminal, then Try again.'
/** A round should start with its whole time limit plus this left on the sign-in. */
export const SIGN_IN_MARGIN_MS = 10 * 60_000
/** Below this, after a refresh, the round doesn't start at all. */
export const SIGN_IN_FLOOR_MS = 5 * 60_000
/** The most of the store MarkOS reads. */
const MAX_STORE_BYTES = 64 * 1024

/** What a token may look like: printable ASCII, no spaces or control characters, 16 to 4096 of them. */
export const TOKEN_SHAPE = /^[\x21-\x7e]{16,4096}$/
/** expiresAt is milliseconds since 1970: 13 digits (seconds would be 10; anything else fails closed). */
const expiryOk = (e: unknown): e is number => typeof e === 'number' && Number.isSafeInteger(e) && String(e).length === 13

export type SignIn = { ok: true; token: string; expiresAt: number } | { ok: false }
export type SignInExpiry = { ok: true; expiresAt: number; token?: string } | { ok: false }

/** The two fields, from the store's JSON text (pure). Nothing of the text leaves here, even in an error. */
export function pickSignIn(raw: string): SignIn {
  let o: unknown
  // JSON.parse's own message quotes the text, so it is dropped unread.
  try { o = JSON.parse(raw) } catch { return { ok: false } }
  const a = o && typeof o === 'object' ? (o as Record<string, unknown>).claudeAiOauth : null
  if (!a || typeof a !== 'object') return { ok: false }
  const { accessToken: t, expiresAt: e } = a as Record<string, unknown>
  if (typeof t !== 'string' || !TOKEN_SHAPE.test(t) || !expiryOk(e)) return { ok: false }
  return { ok: true, token: t, expiresAt: e }
}

/**
 * The same rules as pickSignIn, as a node script for inside the WSL2 distro: `node -e SIGN_IN_JS
 * <expiry|token> <file>`. 'expiry' prints {"expiresAt":N}; 'token' prints the token alone (to the
 * launcher's pipe, never a terminal). Anything else, or any doubt, prints nothing and exits 3.
 */
export const SIGN_IN_JS = `
const fs = require('fs')
const [mode, file] = process.argv.slice(1)
try {
  const st = fs.statSync(file)
  if (!st.isFile() || st.size > ${MAX_STORE_BYTES}) process.exit(3)
  const o = JSON.parse(fs.readFileSync(file, 'utf8'))
  const a = o && typeof o === 'object' ? o.claudeAiOauth : null
  const t = a && typeof a === 'object' ? a.accessToken : null
  const e = a && typeof a === 'object' ? a.expiresAt : null
  if (typeof t !== 'string' || !/${TOKEN_SHAPE.source}/.test(t)) process.exit(3)
  if (typeof e !== 'number' || !Number.isSafeInteger(e) || String(e).length !== 13) process.exit(3)
  if (mode === 'expiry') process.stdout.write(JSON.stringify({ expiresAt: e }) + '\\n')
  else if (mode === 'token') process.stdout.write(t)
  else process.exit(3)
} catch (e) { process.exit(3) }
`

/** The launcher's exit code when it couldn't read the sign-in (nothing else uses it). */
export const AGENT_SH_UNREADABLE = 86
/**
 * Inside WSL2, between the wrapper's `timeout` and bubblewrap, for the round only (never install,
 * tests or the probe): `bash -c AGENT_SH markos-agent <node> <SIGN_IN_JS> <sign-in file> <bwrap argv…>`.
 * It reads the token with the distro's node (stdout into a variable, stdin from nothing so the
 * prompt stays for Claude Code), hands it to bubblewrap on descriptor 3 as `--setenv
 * CLAUDE_CODE_OAUTH_TOKEN <token>` (printf is bash's own, so no program's argv holds it), and execs
 * bubblewrap, whose argv carries `--args 3`. Any failure exits 86, saying nothing.
 */
export const AGENT_SH = `# MarkOS: how the AI Engineer's round gets Claude Code's sign-in inside WSL2 (review 7b sign-in).
# Code passes this text to \`bash -c\`, with: <node> <reader script> <sign-in file> <bubblewrap argv...>.
set -u
node=$1
reader=$2
file=$3
shift 3
token=$("$node" -e "$reader" token "$file" </dev/null 2>/dev/null) || exit ${AGENT_SH_UNREADABLE}
[ -n "$token" ] || exit ${AGENT_SH_UNREADABLE}
exec 3< <(printf -- '--setenv\\0${SIGN_IN_VAR}\\0%s\\0' "$token")
token=
exec "$@"
`

/** The program that is `security`: MARKOS_SECURITY_BIN in tests only (it throws anywhere else). */
export function securityBin(env: Record<string, string | undefined> = process.env): string {
  const test = env.MARKOS_SECURITY_BIN
  if (test) {
    if (!env.VITEST) throw new Error('MARKOS_SECURITY_BIN is for tests only')
    return test
  }
  return SECURITY
}

/** Tests never read a real sign-in store, except the one-off manual check with the real Claude Code. */
const realStoreRefused = (env: Record<string, string | undefined>) => !!env.VITEST && env.MARKOS_REAL_CLAUDE !== '1'

/** Mac: the Keychain item, through `security`, outside any sandbox. */
export function readMacSignIn(env: Record<string, string | undefined> = process.env): Promise<SignIn> {
  let bin: string
  try { bin = securityBin(env) } catch { return Promise.resolve({ ok: false }) }
  if (bin === SECURITY && realStoreRefused(env)) return Promise.resolve({ ok: false })
  const run = /\.m?js$/.test(bin) ? { file: process.execPath, args: [bin, ...SECURITY_ARGS] } : { file: bin, args: [...SECURITY_ARGS] }
  return new Promise(resolve => {
    const chunks: Buffer[] = []
    let size = 0
    let settled = false
    const finish = (v: SignIn) => { if (!settled) { settled = true; clearTimeout(timer); chunks.length = 0; resolve(v) } }
    // spawn, not execFile: execFile's error would carry stdout (the record) and the command line.
    // Its environment: enough to find the login Keychain (HOME, the same one the refresh gets), nothing else.
    const childEnv: Record<string, string> = { PATH: '/usr/bin:/bin' }
    if (env.HOME) childEnv.HOME = env.HOME
    if (env.USER) childEnv.USER = env.USER
    const child = spawn(run.file, run.args, { env: childEnv as unknown as NodeJS.ProcessEnv, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
    const timer = setTimeout(() => { try { child.kill('SIGKILL') } catch { /* gone */ } ; finish({ ok: false }) }, 15_000)
    child.stdout!.on('data', (b: Buffer) => { size += b.length; if (size <= MAX_STORE_BYTES) chunks.push(b) })
    child.on('error', () => finish({ ok: false }))
    child.on('close', (code: number | null) => {
      if (code !== 0 || size > MAX_STORE_BYTES) return finish({ ok: false })
      finish(pickSignIn(Buffer.concat(chunks).toString('utf8').trim()))
    })
  })
}

/** Linux: <home>/.claude/.credentials.json, a plain file, outside bubblewrap. */
export function readLinuxSignIn(home: string | undefined, env: Record<string, string | undefined> = process.env): SignIn {
  if (!home) return { ok: false }
  let account = ''
  try { account = os.userInfo().homedir } catch { /* none */ }
  if (realStoreRefused(env) && home === account) return { ok: false }
  try {
    const f = credentialsPath(home)
    const st = fs.statSync(f)
    if (!st.isFile() || st.size > MAX_STORE_BYTES) return { ok: false }
    return pickSignIn(fs.readFileSync(f, 'utf8'))
  } catch { return { ok: false } }
}

/** WSL2: only expiresAt crosses to Windows (the token stays in the distro until the round's launcher reads it). */
export async function readWslExpiry(route: WslRoute, node: string | null | undefined, o: { signal?: AbortSignal } = {}): Promise<SignInExpiry> {
  if (!node) return { ok: false }
  try {
    const r = await runWsl(wslArgv(route.distro, '/', ['/usr/bin/env', '-i', 'PATH=/usr/local/bin:/usr/bin:/bin', node, '-e', SIGN_IN_JS, 'expiry', credentialsPath(route.home)]), { timeoutMs: 15_000, signal: o.signal })
    if (r.code !== 0) return { ok: false }
    const out = r.stdout.toString('utf8').trim()
    let e: unknown
    try { e = (JSON.parse(out) as { expiresAt?: unknown }).expiresAt } catch { return { ok: false } }
    return expiryOk(e) ? { ok: true, expiresAt: e } : { ok: false }
  } catch { return { ok: false } }
}

/**
 * The sign-in for this computer's route (pure choice, real reads): Mac and Linux give the token and
 * its expiry; WSL2 gives the expiry alone.
 */
export async function readSignIn(kind: 'mac' | 'linux' | 'wsl', o: { home?: string; wsl?: { route: WslRoute; node?: string | null }; signal?: AbortSignal } = {}): Promise<SignInExpiry> {
  if (kind === 'mac') return readMacSignIn()
  if (kind === 'linux') return readLinuxSignIn(o.home)
  if (!o.wsl) return { ok: false }
  return readWslExpiry(o.wsl.route, o.wsl.node, { signal: o.signal })
}
