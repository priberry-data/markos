import path from 'node:path'
import type { Phase } from './sandbox-mac'

// Slice 7a-2 (D94): bubblewrap's arguments on Linux, as argv. A pure function, checked on every OS
// by tests/engineer/sandbox-builders.test.ts.
// - every namespace unshared (no network, no host sockets, no other processes); `--share-net` only
//   in phase install (your lockfile, scripts off) and phase agent (Claude Code, D95);
// - the environment cleared, then only the allowlist set;
// - the system folders and the toolchain's exact folders bound read-only; the copy, the run's temp
//   and a scratch home bound writable at their own paths; /tmp a fresh tmpfs; never $HOME, /mnt,
//   /run or /media, and never a folder that is (or holds) your home, MarkOS's folder or the
//   Engineer's (refused before anything starts);
// - phase test: the copy's node_modules re-bound read-only; phase agent: the copy's `.git` pointer
//   re-bound read-only (a mount point can't be removed or renamed over either);
// - nothing of ~/.claude is bound in any phase (review 7b sign-in, B1; coordinator, 13 Dec 2026: the
//   7b fix round's read-only bind of ~/.claude/.credentials.json is gone, and with it review S6's
//   home mismatch). Claude Code's sign-in reaches phase agent another way: MarkOS reads only the
//   short-lived access token outside bubblewrap (./sign-in.ts) and hands it to bubblewrap on a pipe,
//   `--args <fd>` (NUL-separated arguments read from that descriptor: `--setenv
//   CLAUDE_CODE_OAUTH_TOKEN <token>`), so it is never in any argv, --clearenv still runs first, and
//   the one process that ends up with it in its environment is Claude Code (bubblewrap holds it on
//   the way). Claude Code's temp is the run's (CLAUDE_CODE_TMPDIR, lib/engineer/env.ts), and DNS
//   works through the system files above (resolv.conf, hosts, nsswitch.conf) and the shared network.

export interface BwrapInput {
  phase: Phase
  copy: string
  tmp: string
  home: string
  /** Your home folders (the account's real one, and HOME if different): never bound, nor any folder that holds one. */
  userHomes: string[]
  /** Folders a bind must never expose: MarkOS's folder, the Engineer's git and shield folders, the Engineer's own folder. */
  hidden?: string[]
  toolchain: string[]
  env: Record<string, string>
  /** Whether the copy has a node_modules folder / a .git pointer to re-bind (checked by the caller). */
  hasNodeModules?: boolean
  hasGitPointer?: boolean
  /**
   * Phase agent only: the descriptor bubblewrap reads more arguments from (`--args <fd>`, after the
   * environment is cleared and set): how the round's sign-in token reaches Claude Code, never argv.
   */
  argsFd?: number
}

/** Where Claude Code keeps its sign-in on Linux, under a home folder (read outside the sandbox only, ./sign-in.ts). */
export const credentialsPath = (home: string) => path.posix.join(home, '.claude', '.credentials.json')

/** System folders bound read-only when present (merged-/usr systems link /bin and /lib into /usr). */
export const SYSTEM_RO = ['/usr', '/bin', '/sbin', '/lib', '/lib32', '/lib64', '/libx32',
  '/etc/alternatives', '/etc/ssl', '/etc/ca-certificates', '/etc/pki', '/etc/resolv.conf', '/etc/hosts',
  '/etc/nsswitch.conf', '/etc/passwd', '/etc/group', '/etc/localtime', '/etc/ld.so.cache', '/etc/ld.so.conf', '/etc/ld.so.conf.d']

/** Whether `a` is `b` or a folder that holds it. */
export const holds = (a: string, b: string) => {
  const x = a.replace(/\/+$/, '') || '/'
  const y = b.replace(/\/+$/, '') || '/'
  return y === x || y.startsWith(x === '/' ? '/' : `${x}/`)
}

export function bwrapArgs(i: BwrapInput): string[] {
  const args = ['--unshare-all']
  if (i.phase !== 'test') args.push('--share-net')
  args.push('--die-with-parent', '--new-session', '--clearenv', '--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp')
  for (const p of SYSTEM_RO) args.push('--ro-bind-try', p, p)
  const secret = [...(i.hidden ?? [])]
  for (const p of i.toolchain) {
    // A toolchain folder that is (or holds) your home folder would bind all of it: refused. So is
    // one that holds (or sits in) MarkOS's folder or the Engineer's: a read-only bind still exposes it.
    if (i.userHomes.some(h => holds(p, h))) throw new Error(`The toolchain folder ${p} holds your home folder, so it can't be shared with the sandbox.`)
    if (secret.some(s => holds(p, s) || holds(s, p))) throw new Error(`The toolchain folder ${p} would expose MarkOS's or the Engineer's own folder, so it can't be shared with the sandbox.`)
    args.push('--ro-bind', p, p)
  }
  for (const p of [i.copy, i.tmp, i.home]) {
    if (i.userHomes.some(h => holds(p, h))) throw new Error(`The sandbox folder ${p} holds your home folder.`)
    args.push('--bind', p, p)
  }
  if (i.phase === 'test' && i.hasNodeModules) { const nm = path.posix.join(i.copy, 'node_modules'); args.push('--ro-bind', nm, nm) }
  if (i.phase === 'agent' && i.hasGitPointer) { const g = path.posix.join(i.copy, '.git'); args.push('--ro-bind', g, g) }
  for (const [k, v] of Object.entries(i.env)) args.push('--setenv', k, v)
  if (i.argsFd !== undefined) {
    // Only the round's Claude Code gets more arguments this way, and only from a plain descriptor.
    if (i.phase !== 'agent') throw new Error('Only the agent phase takes arguments from a pipe.')
    if (!Number.isInteger(i.argsFd) || i.argsFd < 3) throw new Error('bubblewrap’s --args takes a descriptor of 3 or more.')
    args.push('--args', String(i.argsFd))
  }
  args.push('--chdir', i.copy, '--')
  return args
}
