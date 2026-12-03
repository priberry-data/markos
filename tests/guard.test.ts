import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { claudeBinary } from '@/lib/llm/providers/claude-code'
import { readSource } from './source'

// Round 1 of the 7a review: tests/setup-env.ts's guard. Every test file runs with its own folder in
// place of every home-like place, an empty git config, no inherited GIT_* variable, and a Claude
// Code that always fails. Judged on the guard's own folder (MARKOS_TEST_GUARD), not on "HOME isn't
// the real home", which a scratch HOME would pass without the guard.

const guard = process.env.MARKOS_TEST_GUARD ?? ''
const inGuard = (p: string | undefined) => !!p && !!guard && (p === guard || p.startsWith(guard + path.sep))

describe('the guard (tests/setup-env.ts)', () => {
  it('has its own fresh folder', () => {
    expect(guard).not.toBe('')
    expect(fs.statSync(guard).isDirectory()).toBe(true)
    expect(path.basename(guard)).toMatch(/^markos-test-/)
  })

  it('points HOME, USERPROFILE, LOCALAPPDATA, APPDATA and the XDG folders into it, and os.homedir() follows', () => {
    for (const k of ['HOME', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_STATE_HOME']) expect(inGuard(process.env[k]), `${k}=${process.env[k]}`).toBe(true)
    expect(inGuard(os.homedir())).toBe(true)
    expect(inGuard(process.env.MARKOS_HOME)).toBe(true)
  })

  it('gives git an empty global config, no system config and no other GIT_* variable', () => {
    expect(process.env.GIT_CONFIG_GLOBAL).toBe(path.join(guard, 'empty-gitconfig'))
    expect(readSource(process.env.GIT_CONFIG_GLOBAL!)).toBe('')
    expect(process.env.GIT_CONFIG_NOSYSTEM).toBe('1')
    expect(Object.keys(process.env).filter(k => k.startsWith('GIT_')).sort()).toEqual(['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM'])
    // What a test's `git config --global` would write lands in the guard's empty file, never ~/.gitconfig.
    const r = spawnSync('git', ['config', '--global', '--show-origin', '--list'], { cwd: guard, encoding: 'utf8' })
    expect(r.stdout.trim()).toBe('')
  })

  it('makes Claude Code a stub that always fails', () => {
    const bin = claudeBinary()!
    expect(bin).toBe(process.env.MARKOS_CLAUDE_BIN)
    expect(path.basename(bin)).toBe('claude-always-fails.mjs')
    const r = spawnSync(process.execPath, [bin, '-p', 'hello'], { encoding: 'utf8' })
    expect(r.status).toBe(1)
  })
})
