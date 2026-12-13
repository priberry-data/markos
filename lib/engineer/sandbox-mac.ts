import path from 'node:path'
// Slice 7a-2 (D94): the Seatbelt profile for /usr/bin/sandbox-exec on a Mac, as text. A pure
// function: tests/engineer/sandbox-builders.test.ts checks it on every OS.
// - network*: denied in phase test. Phases install and agent may only reach remote hosts: never
//   this computer (localhost), never a unix socket (Docker's, MarkOS's database), never a listener;
//   phase agent alone may also reach the system's DNS socket (mDNSResponder), see below;
// - file-write*: denied except the copy, the run's temp, the scratch home and /dev/null; in phase
//   test the copy's node_modules is read-only, and in phase agent the copy's `.git` pointer (any
//   case) can’t be written, removed or replaced; no phase may write (or read) your Keychain folder;
// - file-read*: denied under your home folder (the account's real one, whatever HOME says), the
//   Engineer's own folder, the shared temp and volume folders (/private/var/folders, /private/tmp,
//   /Users/Shared, /Volumes), MarkOS's code folder and backup folder, except the copy, the run's
//   temp, the scratch home and the toolchain's exact folders; MarkOS's support folder and the
//   Engineer's git directories are never readable, even inside an allowed folder;
// - mach-lookup: denied by default. Phases install and test allow none (A51: Node 22+, npm and
//   `node --test` were proven to run without any service, so LaunchServices, AppleEvents, the
//   pasteboard, securityd and DNS are all out for code from your repo);
// - signal: only to processes inside the sandbox, never to another process of yours;
// - process-exec of open, osascript, pbcopy (and afplay, the probe's harmless canary) denied in every
//   phase, and of security in every phase (the Keychain's command line).
// Phase agent is Claude Code itself (D95, A53). It reaches its provider by name, so phase agent
// alone, and nothing else, also allows the mach service com.apple.dnssd.service and the DNS socket
// /private/var/run/mDNSResponder (7b fix round, 13 Dec 2026: each shown needed with the real binary,
// one at a time). The same service also lets a process in the phase browse and advertise Bonjour
// services on your network (review 7b sign-in, N3); the phase already reaches any remote address, so
// that adds reconnaissance of the LAN, never a new way out. Phase agent opens NOTHING of the
// Keychain (review 7b sign-in, B1; coordinator, 13 Dec 2026): /usr/bin/security stays denied,
// ~/Library/Keychains stays unreadable, com.apple.SecurityServer stays out, in every phase. Claude
// Code's sign-in reaches it another way: MarkOS's server reads only the short-lived access token
// outside the sandbox and hands it to that one process through its environment (./sign-in.ts,
// ./runner.ts). Its temp folder is the run's (CLAUDE_CODE_TMPDIR, ./env.ts).
// Later rules win in a Seatbelt profile, so each allow comes after the deny it narrows.

export type Phase = 'install' | 'test' | 'agent'

export interface MacProfileInput {
  phase: Phase
  copy: string
  tmp: string
  home: string
  /** Your home folders: the account's real one and, if different, HOME (reads under both are denied). */
  userHomes: string[]
  /** Other trees whose reads are denied except what the run may read: the Engineer's own folder, temp and volume folders, MarkOS's code and backups. */
  deniedTrees?: string[]
  /** Folders never readable, wherever they are: MarkOS's support folder, the Engineer's git folders. */
  hidden: string[]
  /** The toolchain's real folders (node's, the package manager's). */
  toolchain: string[]
  /** Mach services allowed (A51). Empty: none was needed. */
  machAllow?: string[]
}

/** The mach services the sandbox allows (A51): none. A runner that needs one isn't supported on Mac. */
export const MACH_ALLOW: string[] = []

/** The probe's harmless canary: if the exec deny failed open, it only prints its usage. */
export const MAC_EXEC_CANARY = '/usr/bin/afplay'
/** Programs a test may never start on a Mac: each is a way out without the network. */
export const MAC_EXEC_DENY = ['/usr/bin/open', '/usr/bin/osascript', '/usr/bin/security', '/usr/bin/pbcopy', MAC_EXEC_CANARY]

/** The Keychain's command line: never startable, in any phase. */
export const MAC_SECURITY = '/usr/bin/security'
/** Phase agent only: the mach service Claude Code needs for DNS (never the Keychain's securityd). */
export const MAC_AGENT_MACH = ['com.apple.dnssd.service']
/** Phase agent only: the system's DNS socket (without it, Claude Code's lookups fail with ENOTFOUND). */
export const MAC_DNS_SOCKET = '/private/var/run/mDNSResponder'

/** Shared folders outside your home that hold other programs' files: never readable inside. */
export const MAC_SHARED_DENY = ['/private/var/folders', '/private/tmp', '/Users/Shared', '/Volumes']

/** A string literal for SBPL: backslashes and quotes escaped, no control characters. */
export function sbplString(s: string): string {
  if (/[\u0000-\u001f]/.test(s)) throw new Error('A sandbox path has a control character in it.')
  return `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

/**
 * An SBPL regex matching `<folder>/<name>` and everything under it, the name in any case (APFS is
 * case-insensitive by default, so `.GIT` and `Node_Modules` are the same entries).
 */
export function anyCaseUnder(folder: string, name: string, o: { below?: boolean } = {}): string {
  if (/[\u0000-\u001f"]/.test(folder + name)) throw new Error('A sandbox path has a control character or a quote in it.')
  const esc = (s: string) => s.replace(/[\\^$.*+?()[\]{}|]/g, c => `\\${c}`)
  const ci = [...name].map(ch => (/[a-z]/i.test(ch) ? `[${ch.toLowerCase()}${ch.toUpperCase()}]` : esc(ch))).join('')
  return `(regex #"^${esc(folder)}/${ci}${o.below ? '(/.*)?' : ''}$")`
}

/** Every folder above these paths, up to the root, without repeats. */
export function ancestors(paths: string[]): string[] {
  const out = new Set<string>()
  for (const p of paths) {
    let d = path.posix.dirname(p)
    while (!out.has(d)) { out.add(d); if (d === '/') break; d = path.posix.dirname(d) }
  }
  return [...out]
}

export function profileFor(i: MacProfileInput): string {
  const sub = (p: string) => `(subpath ${sbplString(p)})`
  const writable = [i.copy, i.tmp, i.home]
  const agent = i.phase === 'agent'
  const lines = [
    '(version 1)',
    '(allow default)',
    '(deny network*)',
  ]
  // Phase install: your lockfile only, scripts off. Phase agent is Claude Code itself, which talks
  // to its model provider (D95; 7b settles what else it needs, A53). Both: outbound to remote
  // hosts only. Tests: no network at all.
  if (i.phase !== 'test') {
    lines.push(
      '(allow network-outbound (remote ip "*:*"))',
      '(deny network-outbound (remote ip "localhost:*"))',
    )
  }
  // Phase agent: the DNS socket, for Claude Code's own lookups (no other unix socket).
  if (agent) lines.push(`(allow network-outbound (literal ${sbplString(MAC_DNS_SOCKET)}))`)
  lines.push(
    '(deny file-write*)',
    `(allow file-write* ${writable.map(sub).join(' ')} (literal "/dev/null"))`,
    // Review 7b-2, B1: `subpath` includes the folder itself, so without this a test could remove
    // the copy (or its temp or scratch home) and put a link in its place. What is inside stays writable.
    `(deny file-write* ${writable.map(p => `(literal ${sbplString(p)})`).join(' ')})`,
  )
  // Phase test: what the install put in node_modules stays as it was (a test can't plant a shim there).
  if (i.phase === 'test') lines.push(`(deny file-write* ${anyCaseUnder(i.copy, 'node_modules', { below: true })})`)
  // Phase agent: the copy's `.git` pointer, in any case, can't be written, removed or replaced.
  if (i.phase === 'agent') lines.push(`(deny file-write* ${anyCaseUnder(i.copy, '.git', { below: true })})`)
  lines.push(
    `(deny file-read* ${[...i.userHomes, ...(i.deniedTrees ?? []), ...i.hidden].map(sub).join(' ')})`,
    // What the run may read.
    `(allow file-read* ${[...writable, ...i.toolchain].map(sub).join(' ')})`,
    // Path lookups (realpath, module resolution) lstat every folder above those; metadata only, so
    // a folder above (your home, the Engineer's own folder) still can't be listed or read.
    `(allow file-read-metadata ${ancestors([...writable, ...i.toolchain]).map(a => `(literal ${sbplString(a)})`).join(' ')})`,
  )
  // The hidden folders stay hidden even when one sits inside an allowed folder. (Never an empty
  // filter list: `(deny file-read*)` alone would deny every read.)
  if (i.hidden.length) lines.push(`(deny file-read* file-write* ${i.hidden.map(sub).join(' ')})`)
  lines.push('(deny mach-lookup)')
  const allow = [...(i.machAllow ?? MACH_ALLOW), ...(agent ? MAC_AGENT_MACH : [])]
  if (allow.length) lines.push(`(allow mach-lookup ${allow.map(n => `(global-name ${sbplString(n)})`).join(' ')})`)
  lines.push('(deny signal (target others))')
  lines.push(`(deny process-exec ${MAC_EXEC_DENY.map(p => `(literal ${sbplString(p)})`).join(' ')})`)
  return lines.join('\n') + '\n'
}
