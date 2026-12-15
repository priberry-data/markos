import { HIDDEN_KEY, hideSecrets, holdsSecret, liveSecrets } from '@/lib/company/secret-scan'

// Slice 7a-4 (D96): code's checks on the Engineer's change. Pure: the diff comes in as git printed
// it (raw entries, numstat, the patch, the manifests before and after) and the verdict is code's.
// Whatever the agent wrote, a protected path, an 11th file, a link, a submodule, an executable-bit
// change, a binary over 1 MB or a lockfile change is refused, with plain words saying why.
// There is no plan-approval path in Slice 7: a refused change says why and goes no further.

export const MAX_FILES = 10
export const MAX_BINARY_BYTES = 1024 * 1024
/** Review 7b-3, S6: text files too (a few MB times 10 files doesn't fit GitHub's upload in time). */
export const MAX_TEXT_BYTES = 1024 * 1024
/** Review 7b-3, S3: control, line-break and text-direction characters a file name may not hold. */
export const ODD_NAME = /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/
export const ODD_NAME_REFUSED = 'A changed file’s name holds a control, line-break or text-direction character, so the Engineer doesn’t keep it.'
/** A path as code shows it: every control or direction character written as \u{…}, so none acts. */
export const safeName = (p: string) => p.replace(new RegExp(ODD_NAME.source, 'g'), ch => `\\u{${ch.codePointAt(0)!.toString(16)}}`)
export const KEY_WITHHELD = 'The change held something shaped like a key, so MarkOS didn’t keep it.'

/** Lockfiles, at any depth: changing one is refused (the install runs your committed lockfile only). */
export const LOCKFILES = ['package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lockb', 'bun.lock'] as const
/**
 * Folders whose files run in CI, as hooks, or when an editor or container opens the repo, at any
 * depth: CI providers' (GitHub, CircleCI, Buildkite, GitLab), git hooks (husky), editor and dev
 * container setup (.vscode, .devcontainer).
 */
const PROTECTED_DIRS = ['.github', '.circleci', '.husky', '.buildkite', '.gitlab', '.vscode', '.devcontainer']
/**
 * AI coding-agent configuration, at any depth and in any case. A developer's own agent runs what
 * these hold (hooks, MCP servers, commands, skills) or obeys it (rules, instructions), so a change
 * to one is a way into whoever opens the repo next: Google's threat intelligence saw a planted
 * `.claude/settings.json` fetch a backdoor when Claude Code started (2026). Whole folders: Claude
 * Code, Cursor, Codex, Gemini CLI, Windsurf, Continue, Roo, Cline, Kilo, Kiro, Amazon Q, Junie,
 * opencode, Zed, Qwen, Trae, Augment and the shared .agents/.agent folders. (GitHub Copilot's
 * instructions are under .github/, already protected.)
 */
const AGENT_DIRS = ['.claude', '.cursor', '.codex', '.gemini', '.windsurf', '.continue', '.roo', '.clinerules', '.kilocode', '.kiro',
  '.amazonq', '.junie', '.opencode', '.zed', '.qwen', '.trae', '.augment', '.agents', '.agent']
/** Agent setting and rule files by name (any depth, any case). `.clinerules` is a file or a folder. */
const AGENT_NAMES = ['.mcp.json', '.cursorrules', '.windsurfrules', '.clinerules', '.roorules', '.roomodes', '.kilocodemodes', '.goosehints',
  '.rules', 'opencode.json', 'opencode.jsonc', '.crush.json', 'crush.json']
/** Instruction files (CLAUDE.md, CLAUDE.local.md, AGENTS.md, AGENTS.override.md, AGENT.md, GEMINI.md, …), aider's, Roo's per-mode rules. */
const AGENT_PATTERNS = [/^(claude|agents?|gemini|qwen|crush|warp)(\.[^.]+)?\.md$/, /^\.aider/, /^\.roorules-/]
export const AGENT_CONFIG_REASON = 'is AI-agent configuration: your coding agent runs or obeys it'
/** Folder pairs that hold code a package manager runs: yarn's own release and its plugins. */
const PROTECTED_DIR_PAIRS: Array<[string, string]> = [['.yarn', 'releases'], ['.yarn', 'plugins']]
/** File names (any depth, any case) that run in CI, deploy, build images, hook the package manager or configure the test runner. */
const PROTECTED_NAMES = [
  '.gitlab-ci.yml', 'jenkinsfile', 'vercel.json', 'netlify.toml', 'dockerfile', '.gitattributes', '.gitmodules', '.npmrc',
  'azure-pipelines.yml', 'bitbucket-pipelines.yml', '.travis.yml',
  '.pnpmfile.cjs', '.pnp.cjs', '.pnp.loader.mjs', 'conftest.py',
  ...LOCKFILES.map(l => l.toLowerCase()),
]
/** Name patterns (any depth): wrangler config, test-runner config and setup files, .yarnrc*, .env*, *.pem, Dockerfile.*, pnpm hooks. */
const PROTECTED_PATTERNS = [
  /^wrangler\./, /^dockerfile\./, /^\.yarnrc/, /^\.env/, /\.pem$/, /^\.pnpmfile\./,
  /^(vitest|vite|jest|playwright|cypress|ava)\.config\./, /^vitest\.workspace\./, /^jest\.setup\./, /^vitest\.setup\./, /^setuptests\./,
  /^\.mocharc/, /^karma\.conf\./, /^\.nycrc/, /^\.c8rc/,
]
/** The manifest fields that run code: scripts, bin and the git-hook runners'. */
const RUNNING_FIELDS = ['scripts', 'bin', 'husky', 'simple-git-hooks', 'lint-staged', 'pre-commit', 'gitHooks'] as const
/** Under these, in MarkOS's own repo, a change needs a typed "I read it" (the red banner). */
const MARKOS_CORE = ['lib/company/', 'lib/llm/', 'lib/engineer/', 'scripts/', 'supabase/migrations/']
/** What a changed test file adding one of these gets flagged for ("look closely"). */
const LOOK_CLOSELY: Array<[RegExp, string]> = [
  [/process\.env/, 'process.env'], [/\bfetch\(/, 'fetch('], [/\bhttps?\b/, 'http'], [/\bnet\./, 'net.'], [/child_process/, 'child_process'], [/\beval\b/, 'eval'],
]
const TEST_FILE = /(^|\/)(__tests__|tests?|spec)\/|\.(test|spec)\.[cm]?[jt]sx?$/

export interface DiffEntry { status: string; oldMode: string; newMode: string; path: string; oldPath: string | null }
export interface Manifest { path: string; before: string | null; after: string | null }
export interface ChangeInput {
  /** `git diff-tree -r --raw -z -M` output. */
  raw: string
  /** `--numstat` output (binary files show "-"). */
  numstat: string
  /** The unified diff. */
  patch: string
  /** Each changed package.json, before and after. */
  manifests?: Manifest[]
  /** Sizes of the changed binary files, from the git directory. */
  binarySizes?: Record<string, number>
  /** Review 7b-3, S6: the size of every added or changed file. */
  sizes?: Record<string, number>
}
export interface ChangeVerdict { ok: boolean; refused?: string; flags: string[]; redBanner: boolean; files: string[] }

/** The raw entries: ":old new oldsha newsha status\0path\0" (and a second path for renames and copies). */
export function parseRaw(raw: string): DiffEntry[] {
  const parts = raw.split('\0')
  const out: DiffEntry[] = []
  for (let i = 0; i < parts.length; i++) {
    const head = parts[i].replace(/^\n/, '')
    if (!head.startsWith(':')) continue
    const [oldMode, newMode, , , status] = head.slice(1).split(' ')
    if (/^[RC]/.test(status)) { out.push({ status, oldMode, newMode, oldPath: parts[i + 1], path: parts[i + 2] }); i += 2 }
    else { out.push({ status, oldMode, newMode, oldPath: null, path: parts[i + 1] }); i += 1 }
  }
  return out
}

/** Why a path is protected, or null. */
export function protectedReason(p: string): string | null {
  const segs = p.split('/')
  const lower = segs.map(s => s.toLowerCase())
  const name = lower[lower.length - 1]
  if (lower.includes('.git')) return `${p} is inside a .git folder`
  const dir = PROTECTED_DIRS.find(d => lower.slice(0, -1).includes(d))
  if (dir) return `${p} is in ${dir}/, which runs in your CI, as a git hook or when an editor opens the repo`
  const dirs = lower.slice(0, -1)
  if (dirs.some(d => AGENT_DIRS.includes(d)) || AGENT_NAMES.includes(name) || AGENT_PATTERNS.some(re => re.test(name))) return `${p} ${AGENT_CONFIG_REASON}`
  const pair = PROTECTED_DIR_PAIRS.find(([a, b]) => dirs.some((d, i) => d === a && dirs[i + 1] === b))
  if (pair) return `${p} is in ${pair.join('/')}/, code your package manager runs`
  if ((LOCKFILES as readonly string[]).includes(name)) return `${p} is a lockfile: installs run only from your committed one`
  if (PROTECTED_NAMES.includes(name) || PROTECTED_PATTERNS.some(re => re.test(name))) return `${p} is a protected file (CI, deploys, keys, git settings or the test runner’s config)`
  return null
}

function addedLinesByFile(patch: string): Map<string, string[]> {
  const out = new Map<string, string[]>()
  let current: string | null = null
  for (const line of patch.split('\n')) {
    const m = line.match(/^\+\+\+ (?:b\/(.*)|\/dev\/null)$/)
    if (m) { current = m[1] ?? null; if (current) out.set(current, out.get(current) ?? []); continue }
    if (current && line.startsWith('+') && !line.startsWith('+++')) out.get(current)!.push(line.slice(1))
  }
  return out
}

function runningFieldsChanged(m: Manifest): string[] {
  const read = (t: string | null): Record<string, unknown> | null => { if (t === null) return {}; try { return JSON.parse(t) as Record<string, unknown> } catch { return null } }
  const a = read(m.before), b = read(m.after)
  if (!a || !b) return ['(unreadable)']
  return RUNNING_FIELDS.filter(f => JSON.stringify(a[f] ?? null) !== JSON.stringify(b[f] ?? null))
}

export function checkChange(diff: ChangeInput, o: { productPackageName?: string | null } = {}): ChangeVerdict {
  const entries = parseRaw(diff.raw)
  const files = [...new Set(entries.flatMap(e => [e.path, ...(e.oldPath ? [e.oldPath] : [])]))]
  // Review 7b-3, S3: the names stored and shown never carry a control or direction character.
  const verdict = (refused?: string): ChangeVerdict => ({ ok: !refused, ...(refused ? { refused } : {}), flags: refused ? [] : flags(), redBanner: redBanner(), files: files.map(safeName) })
  const flags = () => {
    const added = addedLinesByFile(diff.patch)
    const out: string[] = []
    for (const [file, lines] of added) {
      if (!TEST_FILE.test(file)) continue
      const text = lines.join('\n')
      for (const [re, label] of LOOK_CLOSELY) if (re.test(text)) out.push(`${file} adds ${label}`)
    }
    return out
  }
  const redBanner = () => o.productPackageName === 'markos' && files.some(f => MARKOS_CORE.some(d => f.startsWith(d)))

  if (!entries.length) return verdict('There’s no change to keep.')
  if (files.some(f => ODD_NAME.test(f))) return verdict(ODD_NAME_REFUSED)
  if (entries.length > MAX_FILES) return verdict(`It changes ${entries.length} files; the Engineer keeps changes to ${MAX_FILES} files or fewer.`)
  for (const p of files) { const why = protectedReason(p); if (why) return verdict(`${why}.`) }
  for (const e of entries) {
    if (e.oldMode === '120000' || e.newMode === '120000') return verdict(`${e.path} is a symbolic link; the Engineer doesn’t add or change links.`)
    if (e.oldMode === '160000' || e.newMode === '160000') return verdict(`${e.path} is a submodule; the Engineer doesn’t add or change submodules.`)
    const exec = (m: string) => m === '100755'
    if ((e.newMode === '100755' && (e.oldMode === '000000' || !exec(e.oldMode))) || (exec(e.oldMode) && e.newMode === '100644')) {
      return verdict(`${e.path} changes whether it can run as a program; the Engineer doesn’t change that.`)
    }
  }
  for (const line of diff.numstat.split('\n')) {
    const m = line.match(/^-\t-\t(.+)$/)
    if (m && (diff.binarySizes?.[m[1]] ?? Infinity) > MAX_BINARY_BYTES) return verdict(`${m[1]} is a binary file over 1 MB.`)
  }
  for (const e of entries) {
    if ((diff.sizes?.[e.path] ?? 0) > MAX_TEXT_BYTES) return verdict(`${e.path} is over 1 MB; the Engineer keeps files of 1 MB or less.`)
  }
  for (const m of diff.manifests ?? []) {
    const changed = runningFieldsChanged(m)
    if (changed.length) return verdict(`It changes what ${m.path} runs (${changed.join(', ')}).`)
  }
  return verdict()
}

/**
 * Review 7b-3, S2 (D104): which triggers a GitHub Actions workflow file names, read by code with no
 * YAML parser, so it over-matches rather than misses: `pull_request` and `push` are looked for in
 * the top-level `on:` (the whole file when there is none), `pull_request_target` anywhere outside a
 * comment. Only the base's own files are read (the change can't touch .github/).
 */
export function workflowTriggers(text: string): { pr: boolean; push: boolean; target: boolean } {
  const lines = text.replace(/\r\n?/g, '\n').split('\n').map(l => l.replace(/(^|\s)#.*$/, '$1'))
  const start = lines.findIndex(l => /^(on|"on"|'on')\s*:/.test(l))
  let on = lines
  if (start >= 0) {
    const end = lines.findIndex((l, i) => i > start && /^[^\s#-]/.test(l))
    on = lines.slice(start, end < 0 ? undefined : end)
  }
  const onText = on.join('\n')
  return { pr: /\bpull_request\b/.test(onText), push: /\bpush\b/.test(onText), target: /\bpull_request_target\b/.test(lines.join('\n')) }
}

/** The `name` in a package.json's text, or null (none, or unreadable). */
export function packageName(pkg: string | null): string | null {
  if (pkg === null) return null
  try { return String((JSON.parse(pkg) as { name?: unknown }).name ?? '') || null } catch { return null }
}

/**
 * The key scan (D96), before anything is stored or shown: `holdsSecret` with every live secret this
 * computer holds (stored outside keys included). A hit withholds the whole output.
 */
export function scanChange(texts: string[], secrets: string[] = liveSecrets()): { ok: boolean; message?: string } {
  return texts.some(t => holdsSecret(t, secrets)) ? { ok: false, message: KEY_WITHHELD } : { ok: true }
}

/** Key-shaped text and exact live values hidden, for text that passed the scan but is shown anyway. */
export function hideKeys(text: string, secrets: string[] = liveSecrets()): string {
  let out = hideSecrets(text)
  for (const s of secrets) if (s && s.length >= 8) out = out.split(s).join(HIDDEN_KEY)
  return out
}
