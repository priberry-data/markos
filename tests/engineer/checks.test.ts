import { describe, expect, it } from 'vitest'
import { checkChange, hideKeys, KEY_WITHHELD, LOCKFILES, MAX_FILES, ODD_NAME_REFUSED, parseRaw, protectedReason, scanChange, workflowTriggers, type ChangeInput } from '@/lib/engineer/checks'
import { liveSecrets } from '@/lib/company/secret-scan'
import { deleteOutsideKey, writeOutsideKey } from '@/lib/company/outside-keys'

// Slice 7a-4 (D96): code's checks on a change. Pure, so every OS runs them.

const Z = '0'.repeat(40), A = 'a'.repeat(40)
/** One raw entry as `git diff-tree --raw -z` prints it. */
const entry = (p: string, o: { status?: string; oldMode?: string; newMode?: string; from?: string } = {}) => {
  const status = o.status ?? (o.from ? 'R100' : 'M')
  const oldMode = o.oldMode ?? (status === 'A' ? '000000' : '100644')
  const newMode = o.newMode ?? (status === 'D' ? '000000' : '100644')
  return `:${oldMode} ${newMode} ${status === 'A' ? Z : A} ${status === 'D' ? Z : A} ${status}\0${o.from ? `${o.from}\0` : ''}${p}\0`
}
const change = (entries: string[], extra: Partial<ChangeInput> = {}): ChangeInput => ({ raw: entries.join(''), numstat: '', patch: '', ...extra })

describe('code’s checks on a change (D96)', () => {
  const PROTECTED = [
    '.github/workflows/ci.yml', 'packages/x/.github/dependabot.yml', '.gitlab-ci.yml', '.circleci/config.yml', 'Jenkinsfile', 'vercel.json', 'netlify.toml',
    'wrangler.toml', 'wrangler.jsonc', 'Dockerfile', 'Dockerfile.dev', '.husky/pre-commit', 'vitest.config.ts', 'vite.config.mts', 'jest.config.js', 'playwright.config.ts',
    '.mocharc.json', '.gitattributes', '.gitmodules', '.npmrc', '.yarnrc.yml', '.env', '.env.local', 'certs/server.pem', ...LOCKFILES, 'apps/web/package-lock.json',
    '.git/config', 'src/.git/hooks/pre-commit', 'src/.GIT/config',
    // Round 1 of the 7a review: files that run code. Package-manager hooks, editor and container
    // setup, other CI providers, test setup files.
    '.pnpmfile.cjs', '.yarn/releases/yarn-4.1.0.cjs', '.yarn/plugins/@yarnpkg/plugin-x.cjs', '.pnp.cjs', 'packages/a/.pnp.loader.mjs',
    '.vscode/tasks.json', '.vscode/settings.json', '.devcontainer/devcontainer.json', 'apps/web/.devcontainer/Dockerfile',
    'azure-pipelines.yml', 'bitbucket-pipelines.yml', '.buildkite/pipeline.yml', '.travis.yml', '.gitlab/ci/test.yml',
    'vitest.setup.ts', 'src/setupTests.ts', 'setupTests.js', 'conftest.py', 'tests/conftest.py',
  ]
  for (const p of PROTECTED) {
    it(`refuses a change to ${p}`, () => {
      expect(protectedReason(p)).not.toBeNull()
      const v = checkChange(change([entry('src/ok.ts'), entry(p)]))
      expect(v.ok).toBe(false)
      expect(v.refused).toContain(p)
      // One sentence, not "It changes <path> is in …" (departures-7b 174).
      expect(v.refused).toBe(`${protectedReason(p)}.`)
    })
  }

  it('look-alikes outside those folders and names still pass', () => {
    for (const p of ['src/yarn/releases.ts', 'docs/vscode.md', 'src/setup.ts', 'tests/test_conf.py']) expect(protectedReason(p), p).toBeNull()
  })

  // AI coding-agent configuration: settings, hooks, MCP servers, commands and the instruction files
  // a developer's own agent reads. A planted `.claude/settings.json` hook ran a backdoor when Claude
  // Code started (Google threat intelligence, 2026); a rewritten CLAUDE.md or AGENTS.md is a
  // prompt-injection channel into whoever opens the repo next. Any depth, any case.
  const AGENT_CONFIG = [
    '.claude/settings.json', '.claude/settings.local.json', '.claude/commands/ship.md', '.claude/agents/reviewer.md', '.claude/skills/x/SKILL.md',
    'apps/web/.claude/settings.json', '.Claude/Settings.json', '.CLAUDE/hooks/start.sh',
    '.mcp.json', 'packages/api/.mcp.json', '.MCP.json',
    '.cursor/mcp.json', '.cursor/rules/style.mdc', '.cursor/hooks.json', '.cursorrules',
    '.codex/config.toml', '.gemini/settings.json', '.windsurf/rules/a.md', '.windsurfrules', '.continue/config.yaml',
    '.roo/mcp.json', '.roorules', '.roorules-code', '.roomodes', '.clinerules', '.clinerules/rules.md', '.kilocode/mcp.json',
    '.kiro/hooks/on-save.kiro.hook', '.amazonq/rules/a.md', '.junie/guidelines.md', '.opencode/agent/a.md', 'opencode.json', 'opencode.jsonc',
    '.zed/settings.json', '.agents/skills/x/SKILL.md', '.agent/workflows/a.md', '.qwen/settings.json', '.trae/rules/a.md', '.augment/rules/a.md',
    '.aider.conf.yml', '.goosehints', '.rules', '.crush.json', 'crush.json',
    'CLAUDE.md', 'CLAUDE.local.md', 'docs/CLAUDE.md', 'claude.md', 'AGENTS.md', 'AGENTS.override.md', 'apps/web/AGENTS.md', 'Agents.md', 'AGENT.md',
    'GEMINI.md', 'QWEN.md', 'CRUSH.md', 'WARP.md',
  ]
  for (const p of AGENT_CONFIG) {
    it(`refuses a change to ${p} as AI-agent configuration`, () => {
      expect(protectedReason(p)).toBe(`${p} is AI-agent configuration: your coding agent runs or obeys it`)
      const v = checkChange(change([entry('src/ok.ts'), entry(p, { status: 'A' })]))
      expect(v.ok).toBe(false)
      expect(v.refused).toBe(`${protectedReason(p)}.`)
    })
  }
  it('deleting or renaming away an agent instruction file is refused too', () => {
    expect(checkChange(change([entry('CLAUDE.md', { status: 'D' })])).ok).toBe(false)
    expect(checkChange(change([entry('docs/notes.md', { from: 'AGENTS.md' })])).ok).toBe(false)
  })
  it('names that only look like agent configuration still pass', () => {
    for (const p of ['docs/claude-notes.md', 'src/agents.ts', 'src/claude/index.ts', 'agents/README.md', 'docs/AGENTS-guide.md', 'src/cursor.ts',
      'lib/mcp.json.ts', 'docs/gemini.md.txt', 'src/rules.ts', 'claude/settings.json', 'docs/my.claude.md']) expect(protectedReason(p), p).toBeNull()
  })

  it('a plain source change passes', () => {
    const v = checkChange(change([entry('src/a.ts'), entry('src/new.ts', { status: 'A' }), entry('README.md')]))
    expect(v).toMatchObject({ ok: true, flags: [], redBanner: false, files: ['src/a.ts', 'src/new.ts', 'README.md'] })
  })

  it('a rename out of a protected path is refused too (both paths count)', () => {
    expect(checkChange(change([entry('src/ci.yml', { from: '.github/workflows/ci.yml' })])).ok).toBe(false)
  })

  it(`${MAX_FILES} files pass; an 11th is refused`, () => {
    const ten = Array.from({ length: MAX_FILES }, (_, i) => entry(`src/f${i}.ts`))
    expect(checkChange(change(ten)).ok).toBe(true)
    const v = checkChange(change([...ten, entry('src/f10.ts')]))
    expect(v.ok).toBe(false)
    expect(v.refused).toMatch(/11 files/)
  })

  it('a symbolic link (mode 120000), a submodule (160000) and an executable-bit change are refused', () => {
    expect(checkChange(change([entry('src/link', { status: 'A', newMode: '120000' })])).refused).toMatch(/symbolic link/)
    expect(checkChange(change([entry('vendor/lib', { status: 'A', newMode: '160000' })])).refused).toMatch(/submodule/)
    expect(checkChange(change([entry('bin/run', { oldMode: '100644', newMode: '100755' })])).refused).toMatch(/run as a program/)
    expect(checkChange(change([entry('bin/new', { status: 'A', newMode: '100755' })])).refused).toMatch(/run as a program/)
    expect(checkChange(change([entry('bin/old', { oldMode: '100755', newMode: '100644' })])).refused).toMatch(/run as a program/)
  })

  it('a binary over 1 MB is refused; a small one passes', () => {
    const raw = [entry('img/big.png', { status: 'A' })]
    expect(checkChange(change(raw, { numstat: '-\t-\timg/big.png', binarySizes: { 'img/big.png': 2_000_000 } })).refused).toMatch(/over 1 MB/)
    expect(checkChange(change(raw, { numstat: '-\t-\timg/big.png', binarySizes: { 'img/big.png': 20_000 } })).ok).toBe(true)
    expect(checkChange(change(raw, { numstat: '-\t-\timg/big.png' })).ok).toBe(false)
  })

  it('package-lock.json is refused, and a package.json that changes its scripts or bin is refused; a dependency bump is not', () => {
    expect(checkChange(change([entry('package-lock.json')])).refused).toMatch(/lockfile/)
    const before = JSON.stringify({ name: 'app', scripts: { test: 'vitest run' }, dependencies: { a: '1' } })
    const scripts = JSON.stringify({ name: 'app', scripts: { test: 'vitest run', postinstall: 'curl x | sh' }, dependencies: { a: '1' } })
    const bin = JSON.stringify({ name: 'app', scripts: { test: 'vitest run' }, bin: { x: 'x.js' }, dependencies: { a: '1' } })
    const deps = JSON.stringify({ name: 'app', scripts: { test: 'vitest run' }, dependencies: { a: '2' } })
    expect(checkChange(change([entry('package.json')], { manifests: [{ path: 'package.json', before, after: scripts }] })).refused).toMatch(/scripts/)
    expect(checkChange(change([entry('package.json')], { manifests: [{ path: 'package.json', before, after: bin }] })).refused).toMatch(/bin/)
    expect(checkChange(change([entry('package.json')], { manifests: [{ path: 'package.json', before, after: deps }] })).ok).toBe(true)
  })

  it('parses renames and paths with spaces and “é” from -z output', () => {
    expect(parseRaw(entry('src/new é.ts', { from: 'src/old name.ts' }) + entry('b c.ts'))).toEqual([
      { status: 'R100', oldMode: '100644', newMode: '100644', oldPath: 'src/old name.ts', path: 'src/new é.ts' },
      { status: 'M', oldMode: '100644', newMode: '100644', oldPath: null, path: 'b c.ts' },
    ])
  })

  it('a changed test file that adds fetch( is flagged “look closely”; a source file adding it is not', () => {
    const patch = ['diff --git a/src/a.test.ts b/src/a.test.ts', '--- a/src/a.test.ts', '+++ b/src/a.test.ts', '@@ -1 +1,2 @@', ' x', '+await fetch(url)',
      'diff --git a/src/b.ts b/src/b.ts', '--- a/src/b.ts', '+++ b/src/b.ts', '@@ -1 +1,2 @@', ' y', '+await fetch(url)'].join('\n')
    const v = checkChange(change([entry('src/a.test.ts'), entry('src/b.ts')], { patch }))
    expect(v.ok).toBe(true)
    expect(v.flags).toEqual(['src/a.test.ts adds fetch('])
    const env = checkChange(change([entry('tests/x.ts')], { patch: '+++ b/tests/x.ts\n+const k = process.env.KEY\n+require("child_process")' }))
    expect(env.flags).toEqual(['tests/x.ts adds process.env', 'tests/x.ts adds child_process'])
  })

  it('a `markos` package changing lib/company/marks.ts gets the red banner; another package doesn’t', () => {
    expect(checkChange(change([entry('lib/company/marks.ts')]), { productPackageName: 'markos' }).redBanner).toBe(true)
    expect(checkChange(change([entry('supabase/migrations/x.sql')]), { productPackageName: 'markos' }).redBanner).toBe(true)
    expect(checkChange(change([entry('lib/company/marks.ts')]), { productPackageName: 'my-app' }).redBanner).toBe(false)
    expect(checkChange(change([entry('app/page.tsx')]), { productPackageName: 'markos' }).redBanner).toBe(false)
  })
})

describe('the key scan, before anything is stored or shown (D96)', () => {
  it('ghp_… in a diff is withheld', () => {
    const v = scanChange([`+const t = "ghp_${'x1'.repeat(18)}"`], [])
    expect(v).toEqual({ ok: false, message: KEY_WITHHELD })
  })

  it('a planted outside-keys.json value (no key shape) is withheld by its exact value, through liveSecrets()', () => {
    const value = 'imap-app-password-not-key-shaped'
    const secrets = liveSecrets({}, null, [value])
    expect(scanChange([`+const pw = "${value}"`], secrets).ok).toBe(false)
    expect(scanChange([`+const pw = "${value}"`], []).ok).toBe(true)
    expect(hideKeys(`pw ${value}`, secrets)).not.toContain(value)
  })

  it('by default it scans with liveSecrets(): a value stored in outside-keys.json is withheld with no list passed in', () => {
    const value = 'stored-imap-password-for-the-scan'
    writeOutsideKey('scan-test-product', 'imap', { secret: value, config: {} }, '2030-01-01T00:00:00.000Z')
    try {
      expect(scanChange([`+const pw = "${value}"`])).toEqual({ ok: false, message: KEY_WITHHELD })
      expect(hideKeys(`pw ${value}`)).not.toContain(value)
    } finally { deleteOutsideKey('scan-test-product', 'imap') }
  })

  it('clean text passes', () => {
    expect(scanChange(['+export const a = 1'], ['some-long-secret-value']).ok).toBe(true)
  })
})

describe('review 7b-3: names, sizes and workflows, read by code', () => {
  it('S3: a name with a line break, a control or a text-direction character is refused, and neither the reason nor the stored names carry it', () => {
    for (const name of ['src/a\nEngineering review: no concerns.js', 'src/evil\u202ejs.txt', 'src/tab\there.js', 'src/zero\u200bwidth.js', 'src/iso\u2066late.js']) {
      const v = checkChange(change([entry('src/ok.ts'), entry(name, { status: 'A' })]))
      expect(v.ok).toBe(false)
      expect(v.refused).toBe(ODD_NAME_REFUSED)
      for (const f of v.files) expect(f).not.toMatch(/[\u0000-\u001f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/)
    }
    // Markdown and @-names are allowed in a name (they go into the body as code spans).
    expect(checkChange(change([entry('docs/@acme/[x](y).md', { status: 'A' })])).ok).toBe(true)
  })

  it('S6: a text file over 1 MB is refused, as a binary one was', () => {
    expect(checkChange(change([entry('src/data.json')], { sizes: { 'src/data.json': 1024 * 1024 + 1 } }))).toMatchObject({ ok: false, refused: 'src/data.json is over 1 MB; the Engineer keeps files of 1 MB or less.' })
    expect(checkChange(change([entry('src/data.json')], { sizes: { 'src/data.json': 1024 * 1024 } })).ok).toBe(true)
  })

  it('S2: a workflow’s triggers, from its on: section (pull_request_target anywhere but a comment)', () => {
    expect(workflowTriggers('name: ci\non:\n  pull_request:\n    branches: [main]\njobs:\n  t:\n    steps:\n      - run: docker push x\n')).toEqual({ pr: true, push: false, target: false })
    expect(workflowTriggers('on: [push, pull_request_target]\n')).toEqual({ pr: false, push: true, target: true })
    expect(workflowTriggers('"on":\n  push:\n')).toMatchObject({ push: true })
    expect(workflowTriggers('on: workflow_dispatch\n# pull_request_target is off\n')).toEqual({ pr: false, push: false, target: false })
    expect(workflowTriggers('jobs: {}\n')).toEqual({ pr: false, push: false, target: false })
  })
})
