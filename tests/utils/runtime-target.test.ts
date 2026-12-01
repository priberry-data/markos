import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { recordTarget, resetRuntime, runtimeTarget } from '../../scripts/runtime-target.mjs'
import { readSource } from '../source'

// The database runtime follows the system it runs on: an Intel Node under Rosetta used to get the
// x64 runtime and now gets the arm64 one, so the x64 PostgREST must not be kept.
const PKGS = { 'darwin-arm64': '@embedded-postgres/darwin-arm64', 'darwin-x64': '@embedded-postgres/darwin-x64' }
const dirs: string[] = []
function runtime(installed: string[] = [], extra = false) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'markos-runtime-'))
  dirs.push(d)
  for (const t of installed) {
    const p = path.join(d, 'node_modules', PKGS[t as keyof typeof PKGS])
    fs.mkdirSync(p, { recursive: true })
    fs.writeFileSync(path.join(p, 'package.json'), '{}')
  }
  if (extra) { fs.mkdirSync(path.join(d, 'bin')); fs.writeFileSync(path.join(d, 'bin', 'postgrest'), 'x86-64') }
  return d
}
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }) })

describe('the database runtime’s system', () => {
  it('an x64 runtime from before, now running as arm64: set it up again', () => {
    expect(runtimeTarget(runtime(['darwin-x64'], true), 'darwin-arm64', PKGS)).toEqual({ mismatch: true, from: 'darwin-x64' })
  })
  it('a runtime already holding this system’s Postgres (no record yet) is a match, never wiped', () => {
    expect(runtimeTarget(runtime(['darwin-arm64'], true), 'darwin-arm64', PKGS)).toEqual({ mismatch: false, from: 'darwin-arm64' })
  })
  it('a fresh folder is a match', () => {
    expect(runtimeTarget(runtime(), 'darwin-arm64', PKGS)).toEqual({ mismatch: false, from: null })
  })
  it('the record decides once written', () => {
    const d = runtime(['darwin-x64'])
    recordTarget(d, 'darwin-x64')
    expect(runtimeTarget(d, 'darwin-x64', PKGS).mismatch).toBe(false)
    expect(runtimeTarget(d, 'darwin-arm64', PKGS)).toEqual({ mismatch: true, from: 'darwin-x64' })
  })
  it('a reset removes the old Postgres and the old PostgREST', () => {
    const d = runtime(['darwin-x64'], true)
    resetRuntime(d)
    expect(fs.existsSync(path.join(d, 'bin', 'postgrest'))).toBe(false)
    expect(fs.existsSync(path.join(d, 'node_modules'))).toBe(false)
    expect(runtimeTarget(d, 'darwin-arm64', PKGS)).toEqual({ mismatch: false, from: null })
  })
  it('native-db.mjs checks it in install and start', () => {
    const src = readSource(path.join(__dirname, '../../scripts/native-db.mjs'))
    expect(src.slice(src.indexOf('async function install()'), src.indexOf('async function migrate()'))).toMatch(/runtimeTarget\(/)
    expect(src.slice(src.indexOf('async function start()'), src.indexOf('function stop()'))).toMatch(/runtimeTarget\(/)
  })
})
