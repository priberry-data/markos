import path from 'node:path'
import { MARKOS_PRIVATE_FILES, ruleDir, SECRET_FILE_GLOBS } from '@/lib/llm/providers/claude-code'

// Slice 7a-3 (D92): the AI Engineer's Claude Code argv. A pure function. Five file tools and no
// others (no Bash, no web, no Task, no MCP), allowed only inside the copy, with every secret file,
// the copy's git pointer, the Engineer's git folders, MarkOS's folder and the home credential paths
// denied. No --add-dir: the working folder is the copy.
// Paths use `//`, which Claude Code's permission rules read as filesystem-absolute (ruleDir, as
// lib/llm/providers/claude-code.ts writes them). Whether Glob and Grep take path rules, and the
// settings-source flag, are A49/A64: the hand gate (the coordinator's) confirms both.

/**
 * Slice 7b-0 (D115, A48): the Claude Code version this argv was checked against, `claude --version`
 * on the build Mac (3 Dec 2026). The runtime check refuses an older CLI; a newer one that drops or
 * renames a flag fails the preflight (D90) before any repo of yours is touched.
 */
export const MIN_CLAUDE_CODE = '2.1.302'
/**
 * Each flag the runner passes, as `claude --help` of MIN_CLAUDE_CODE lists it (departures-7b):
 * 'documented' is in the help; 'accepted' is missing from the help but a real one-line run took it
 * (the coordinator's hand gate, departures-7a item 77). `--max-turns` is only accepted, so the
 * runner's own 30-minute timer stays the real limit.
 */
export const FLAGS_AT_MIN: Readonly<Record<string, 'documented' | 'accepted'>> = {
  '-p': 'documented', '--output-format': 'documented', '--verbose': 'documented', '--no-session-persistence': 'documented',
  '--safe-mode': 'documented', '--restricted': 'documented', '--strict-mcp-config': 'documented', '--disable-slash-commands': 'documented',
  '--permission-mode': 'documented', '--model': 'documented', '--max-turns': 'accepted', '--system-prompt': 'documented',
  '--tools': 'documented', '--allowedTools': 'documented', '--disallowedTools': 'documented', '--setting-sources': 'documented',
}

/** A `claude --version` line ("2.1.302 (Claude Code)") as [major, minor, patch], or null. */
export function parseClaudeVersion(text: string | null | undefined): [number, number, number] | null {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(text ?? '')
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
}

/** Whether a `claude --version` line is at least MIN_CLAUDE_CODE. Unreadable counts as too old. */
export function versionAtLeast(text: string | null | undefined, min: string = MIN_CLAUDE_CODE): boolean {
  const v = parseClaudeVersion(text)
  const m = parseClaudeVersion(min)!
  if (!v) return false
  for (let i = 0; i < 3; i++) if (v[i] !== m[i]) return v[i] > m[i]
  return true
}

export const ENGINEER_TOOLS = ['Read', 'Glob', 'Grep', 'Edit', 'Write'] as const
/** The tools whose deny rules carry paths (Claude Code applies Read's denies to Glob and Grep too, best effort). */
const PATH_DENY_TOOLS = ['Read', 'Edit', 'Write'] as const
export const MAX_TURNS = 40
/** Leaves out every settings file (yours, the repo's, the copy's local one): only these flags rule (A49). */
export const SETTING_SOURCES: [string, string] = ['--setting-sources', '']

/** Home folders and files that hold credentials, never readable or writable by the agent. */
export const HOME_CREDENTIALS = ['.ssh', '.config/gh', '.aws', '.npmrc', '.netrc', '.git-credentials', '.docker', '.kube', '.gnupg',
  '.config/gcloud', '.azure', '.claude/.credentials.json', 'Library/Keychains'] as const

export interface EngineerArgsInput {
  /** The copy's work tree (the working folder). */
  copy: string
  model: string
  system: string
  /** The Engineer's folder (its git folders are denied). */
  engineerRoot: string
  /** MarkOS's support folder (denied whole). */
  support: string
  home: string
  maxTurns?: number
  platform?: string
  /** 7b-4 (D92), review 7b-4 S5: Claude Code runs inside WSL2, where /mnt is your Windows drives: all of it denied. */
  wsl?: boolean
}

export function engineerArgs(i: EngineerArgsInput): string[] {
  const platform = i.platform ?? process.platform
  const p = (dir: string) => `/${ruleDir(dir, platform)}`
  const join = platform === 'win32' ? path.win32.join : path.posix.join
  const copy = p(i.copy)
  const allowed = ENGINEER_TOOLS.map(t => `${t}(${copy}/**)`)
  const denyPaths = [
    // Secret files inside the copy and everywhere.
    ...SECRET_FILE_GLOBS.map(g => `${copy}/${g}`),
    ...SECRET_FILE_GLOBS.map(g => `//${g}`),
    // The copy's git pointer, and the Engineer's git folders.
    `${copy}/.git`, `${copy}/.git/**`, `${p(join(i.engineerRoot, 'git'))}/**`,
    // MarkOS's whole folder, and its private files by name.
    `${p(i.support)}/**`,
    ...[...MARKOS_PRIVATE_FILES, 'ai-policy.json'].map(f => p(join(i.support, f))),
    // The home credential paths.
    ...HOME_CREDENTIALS.flatMap(c => [p(join(i.home, c)), `${p(join(i.home, c))}/**`]),
    // D92 on WSL: your Windows drives, whole (bubblewrap never binds them either: review 7b-4, B1).
    ...(i.wsl ? [p('/mnt'), `${p('/mnt')}/**`] : []),
  ]
  const denied = PATH_DENY_TOOLS.flatMap(t => denyPaths.map(d => `${t}(${d})`))
  return [
    '-p',
    '--output-format', 'stream-json',
    '--verbose',
    '--no-session-persistence',
    '--safe-mode',
    '--restricted',
    '--strict-mcp-config',
    '--disable-slash-commands',
    '--permission-mode', 'dontAsk',
    '--model', i.model,
    '--max-turns', String(i.maxTurns ?? MAX_TURNS),
    '--system-prompt', i.system,
    '--tools', ENGINEER_TOOLS.join(','),
    '--allowedTools', allowed.join(','),
    '--disallowedTools', denied.join(','),
    ...SETTING_SOURCES,
  ]
}
