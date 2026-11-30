import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { cwdOf, programsUnder } from '../../scripts/proc-info.mjs'

// What uninstall asks the system, against real processes (Mac and Linux; Windows reads a
// server's own command line instead, which Next.js's rename doesn't change there).
const posix = process.platform !== 'win32'
const children: ChildProcess[] = []
const temps: string[] = []
afterEach(() => {
  for (const c of children.splice(0)) c.kill('SIGKILL')
  for (const t of temps.splice(0)) fs.rmSync(t, { recursive: true, force: true })
})
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'mk-proc-')); temps.push(d); return d }
const until = async (ok: () => boolean) => { for (let i = 0; i < 50 && !ok(); i++) await new Promise((r) => setTimeout(r, 100)) }

describe.skipIf(!posix)('proc-info', () => {
  it("finds a renamed server's folder (ps shows only its new title)", async () => {
    const dir = tmp()
    // What Next.js does at start: process.title = 'next-server (vX)'.
    const child = spawn(process.execPath, ['-e', "process.title = 'next-server (v0.0.0)'; setInterval(() => {}, 1000)"], { cwd: dir, stdio: 'ignore' })
    children.push(child)
    const ps = () => spawnSync('ps', ['-o', 'command=', '-p', String(child.pid)], { encoding: 'utf8' }).stdout.trim()
    await until(() => ps().startsWith('next-server'))
    // The reason uninstall can't go by the command line on these systems.
    expect(ps()).toMatch(/^next-server/)
    expect(fs.realpathSync(cwdOf(child.pid!)!)).toBe(fs.realpathSync(dir))
  })

  it('a process that is gone has no folder', () => {
    const r = spawnSync(process.execPath, ['-e', ''])
    expect(r.status).toBe(0)
    expect(cwdOf(r.pid!)).toBeNull()
  })

  it('lists a program running from inside a folder, and nothing for a folder nothing runs from', async () => {
    const dir = tmp()
    const bin = path.join(dir, 'runtime', 'bin')
    fs.mkdirSync(bin, { recursive: true })
    const sleep = path.join(bin, 'sleep')
    fs.copyFileSync('/bin/sleep', sleep)
    fs.chmodSync(sleep, 0o755)
    const child = spawn(sleep, ['30'], { stdio: 'ignore' })
    children.push(child)
    await until(() => programsUnder(path.join(dir, 'runtime')).length > 0)
    expect(programsUnder(path.join(dir, 'runtime')).join('\n')).toContain(`process ${child.pid} `)
    expect(programsUnder(path.join(dir, 'nothing-here'))).toEqual([])
    fs.mkdirSync(path.join(dir, 'empty'))
    expect(programsUnder(path.join(dir, 'empty'))).toEqual([])
  })
})
