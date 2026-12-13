import path from 'node:path'

// Slice 7a-3 (D92): the AI Engineer's Claude Code environment, built from nothing. A pure function
// (tests/engineer/runner.test.ts feeds it a polluted parent). Nothing else passes, so these are
// absent: ANTHROPIC_*, CLAUDECODE, CLAUDE_CODE_*, SSH_AUTH_SOCK, GIT_* (except the one code sets,
// GIT_CEILING_DIRECTORIES), GH_TOKEN, GITHUB_TOKEN, NPM_TOKEN, MARKOS_*, SUPABASE_*, DATA_URL_* and
// anything ending _KEY, _TOKEN, _SECRET or _PASSWORD. The one CLAUDE_CODE_* name set here is
// CLAUDE_CODE_TMPDIR, the run's own temp (7b fix round: Claude Code otherwise keeps a per-user
// folder under /tmp, which the sandbox denies); a parent's value never passes.
// THE ONE EXCEPTION (review 7b sign-in, B1; coordinator, 13 Dec 2026): the round's one Claude Code
// process also gets CLAUDE_CODE_OAUTH_TOKEN, a short-lived Claude sign-in token (hours; not your
// refresh token, not any other service's token), so it can talk to Claude. It is never part of this
// allowlist: lib/engineer/runner.ts adds it at that one spawn only (./sign-in.ts reads it outside the
// sandbox), so the sign-in refresh call, the version check, git, the install and the tests, which all
// build their environment here or from nothing, never get it. A parent's value never passes either.

/**
 * The names it may hold on a Mac or Linux. GIT_CEILING_DIRECTORIES is the copy's parent folder, so
 * a git started inside never climbs out of the copy looking for a repository (round 1 of the 7a review).
 */
export const ENGINEER_ENV_KEYS = ['PATH', 'HOME', 'USER', 'LOGNAME', 'LANG', 'LC_ALL', 'TERM', 'TMPDIR', 'CLAUDE_CODE_TMPDIR', 'GIT_CEILING_DIRECTORIES'] as const
/**
 * Windows only, to start a process at all (the stand-in on windows-latest; from 7b-4 Claude Code
 * runs inside WSL2 and gets the list above): the system folder, the shell, executable extensions,
 * the profile folder and the temp folders (the run's own).
 */
export const ENGINEER_ENV_KEYS_WINDOWS = ['SystemRoot', 'windir', 'ComSpec', 'PATHEXT', 'USERPROFILE', 'TEMP', 'TMP'] as const

/** PATH: the claude binary's folder, then the system's, fixed. */
export function engineerPath(claudeBin: string, platform: string = process.platform, parent: Record<string, string | undefined> = {}): string {
  if (platform === 'win32') {
    const root = parent.SystemRoot ?? 'C:\\Windows'
    return [path.win32.dirname(claudeBin), `${root}\\System32`, root].join(';')
  }
  return [path.posix.dirname(claudeBin), '/usr/bin', '/bin', '/usr/local/bin', '/opt/homebrew/bin'].join(':')
}

export function engineerEnv(parent: Record<string, string | undefined>, o: { claudeBin: string; tmp: string; work: string; platform?: string }): Record<string, string> {
  const platform = o.platform ?? process.platform
  const env: Record<string, string> = {
    PATH: engineerPath(o.claudeBin, platform, parent),
    GIT_CEILING_DIRECTORIES: (platform === 'win32' ? path.win32 : path.posix).dirname(o.work),
    // The real home: Claude Code finds its sign-in there.
    HOME: parent.HOME ?? parent.USERPROFILE ?? '',
    TERM: 'dumb',
    TMPDIR: o.tmp,
  }
  // Claude Code's own temp folder: the run's temp (code's value, never the parent's).
  if (o.tmp) env.CLAUDE_CODE_TMPDIR = o.tmp
  for (const k of ['USER', 'LOGNAME', 'LANG', 'LC_ALL'] as const) if (parent[k]) env[k] = parent[k]!
  if (platform === 'win32') {
    for (const k of ['SystemRoot', 'windir', 'ComSpec', 'PATHEXT', 'USERPROFILE'] as const) if (parent[k]) env[k] = parent[k]!
    env.TEMP = o.tmp
    env.TMP = o.tmp
  }
  if (!env.HOME) delete (env as Partial<typeof env>).HOME
  return env
}
