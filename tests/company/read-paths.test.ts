import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { clearReadPathsCache, readPathsSafe, uncoveredSecret } from '@/lib/company/read-paths'
import { SECRET_FILE_GLOBS } from '@/lib/llm/providers/claude-code'

// Decision 2: Claude Code opens a folder itself only if its own deny rules
// already cover every secret-looking file there. Otherwise the digest.
let root = ''
beforeEach(() => { root = mkdtempSync(path.join(tmpdir(), 'markos-rp-')); clearReadPathsCache() })
afterEach(() => rmSync(root, { recursive: true, force: true }))
const put = (rel: string) => { mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); writeFileSync(path.join(root, rel), 'x') }

describe('read paths and secret files', () => {
  it('a clean folder may be opened directly', async () => {
    put('src/index.ts'); put('README.md')
    expect(await readPathsSafe([root])).toBe('paths')
  })

  it('a .env file is fine: Claude Code is already denied it', async () => {
    put('.env.local'); put('src/a.ts')
    expect(await readPathsSafe([root])).toBe('paths')
  })

  it('a gitignored credentials file or a .key file sends it to the digest', async () => {
    put('config/credentials.json')
    writeFileSync(path.join(root, '.gitignore'), 'config/\n')
    expect(await readPathsSafe([root])).toBe('digest')
    clearReadPathsCache(); rmSync(path.join(root, 'config'), { recursive: true })
    put('certs/server.key')
    expect(await readPathsSafe([root])).toBe('digest')
  })

  it('secret names are found in any case, but the deny rules cover only their own case', async () => {
    expect(uncoveredSecret('/a/Secrets.JSON')).toBe(true)
    // Claude Code's globs are case for case: on Linux, **/*.pem doesn't match PROD.PEM.
    expect(uncoveredSecret('/a/.env')).toBe(false)
    expect(uncoveredSecret('/a/.ENV')).toBe(true)
    expect(uncoveredSecret('/a/config/PROD.PEM')).toBe(true)
    expect(uncoveredSecret('/a/ID_RSA')).toBe(true)
    put('config/PROD.PEM')
    expect(await readPathsSafe([root])).toBe('digest')
  })

  // Making a link can need extra rights on Windows: then there is nothing to check.
  const link = (target: string, at: string, type?: 'dir' | 'file') => {
    try { symlinkSync(target, path.join(root, at), type); return true } catch { return false }
  }

  it('never walks into a linked folder, and a link out of the folder means the digest', async (ctx) => {
    const outside = mkdtempSync(path.join(tmpdir(), 'markos-rp-out-'))
    writeFileSync(path.join(outside, 'notes.md'), 'x')
    try {
      put('src/a.ts')
      if (!link(outside, 'linked', 'dir')) return ctx.skip()
      expect(await readPathsSafe([root])).toBe('digest')
    } finally { rmSync(outside, { recursive: true, force: true }) }
  })

  it('a link with an innocent name to a secret means the digest (the deny rules match the name)', async (ctx) => {
    const outside = mkdtempSync(path.join(tmpdir(), 'markos-rp-out-'))
    writeFileSync(path.join(outside, 'credentials'), 'x')
    try {
      put('src/a.ts')
      if (!link(path.join(outside, 'credentials'), 'config-creds.txt', 'file')) return ctx.skip()
      expect(await readPathsSafe([root])).toBe('digest')
    } finally { rmSync(outside, { recursive: true, force: true }) }
    // Inside the folder too: notes.txt -> .env is read as notes.txt.
    rmSync(path.join(root, 'config-creds.txt')); clearReadPathsCache()
    put('.env')
    link(path.join(root, '.env'), 'notes.txt', 'file')
    expect(await readPathsSafe([root])).toBe('digest')
  })

  it('a linked node_modules (a worktree shares one) is skipped like any node_modules', async (ctx) => {
    const outside = mkdtempSync(path.join(tmpdir(), 'markos-rp-nm-'))
    try {
      put('src/a.ts')
      mkdirSync(path.join(outside, 'node_modules'))
      if (!link(path.join(outside, 'node_modules'), 'node_modules', 'dir')) return ctx.skip()
      expect(await readPathsSafe([root])).toBe('paths')
    } finally { rmSync(outside, { recursive: true, force: true }) }
  })

  it('a skipped name is no hiding place: dist -> a folder outside means the digest', async (ctx) => {
    const outside = mkdtempSync(path.join(tmpdir(), 'markos-rp-aws-'))
    writeFileSync(path.join(outside, 'credentials'), 'x')
    try {
      put('src/a.ts')
      if (!link(outside, 'dist', 'dir')) return ctx.skip()
      expect(await readPathsSafe([root])).toBe('digest')
      // node_modules pointing at something that isn't a node_modules folder: the same.
      rmSync(path.join(root, 'dist')); clearReadPathsCache()
      link(outside, 'node_modules', 'dir')
      expect(await readPathsSafe([root])).toBe('digest')
    } finally { rmSync(outside, { recursive: true, force: true }) }
  })

  it('a link to an ordinary file in the same folder is fine', async (ctx) => {
    put('docs/guide.md')
    if (!link(path.join(root, 'docs', 'guide.md'), 'GUIDE.md', 'file')) return ctx.skip()
    expect(await readPathsSafe([root])).toBe('paths')
  })

  it('the deny rules MarkOS checks against are still Claude Code’s', () => {
    // If lib/llm's globs change, coveredByDenyRules must change with them.
    expect([...SECRET_FILE_GLOBS]).toEqual(['**/.env*', '**/*.pem', '**/id_rsa*', '**/id_ed25519*', '**/id_ecdsa*', '**/id_dsa*', '**/.ssh/**'])
  })
})
