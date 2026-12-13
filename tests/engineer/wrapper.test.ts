import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { RUN_SH } from '@/lib/engineer/run-sh'
import { readSource } from '../source'

// Slice 7b-4 (D100): the wrapper every long command inside WSL2 runs in (scripts/engineer/run.sh).
// Killing wsl.exe on Windows doesn't end what it started inside Linux, so the wrapper does: it
// starts the command in a new process group (setsid) under `timeout --kill-after`, and when its own
// stdin closes (MarkOS ended, or Stop killed wsl.exe) it kills that whole group.
// These run the real script under a real bash on Linux (CI's ubuntu runner and the Linux rehearsal).
// A Mac has no setsid or timeout, and Windows has no Linux: there they are skipped, with the reason.

const repo = path.resolve(__dirname, '../..')
const has = (cmd: string) => spawnSync('sh', ['-c', `command -v ${cmd}`], { stdio: 'ignore' }).status === 0
const reason = process.platform === 'win32' ? 'Windows: the wrapper runs inside WSL2 (Linux)'
  : process.platform === 'darwin' ? 'Mac: no setsid or GNU timeout here; the Linux rehearsal and CI run these'
  : !has('setsid') || !has('timeout') || !has('bash') ? 'setsid, timeout or bash is missing'
  : ''

describe('the wrapper’s text, on every OS', () => {
  it('lib/engineer/run-sh.ts holds exactly scripts/engineer/run.sh', () => {
    expect(RUN_SH).toBe(readSource(path.join(repo, 'scripts', 'engineer', 'run.sh')))
  })

  it('it kills the whole group (-group), with --kill-after, and reads its own stdin on fd 3 only', () => {
    expect(RUN_SH).toContain('setsid timeout --kill-after=10s "$limit" "$@" <"$input" 3<&-')
    expect(RUN_SH).toContain('kill -KILL -- "-$group"')
    expect(RUN_SH).toMatch(/while IFS= read -r _; do :; done <&3/)
  })
})

describe.skipIf(!!reason)(`the wrapper under a real bash${reason ? ` (skipped: ${reason})` : ''}`, () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'markos-wrapper-')))
  afterAll(() => { fs.rmSync(tmp, { recursive: true, force: true }) })
  // Read from /proc, and a zombie counts as gone: a killed process whose parent died waits for
  // pid 1 to reap it, and in a container pid 1 may never do that (the rehearsal's `sleep infinity`).
  const stat = (pid: number | string) => { try { const s = readSource(`/proc/${pid}/stat`).replace(/^.*\) /, '').split(' '); return { state: s[0], pgrp: Number(s[2]) } } catch { return null } }
  const alive = (pid: number) => { const s = stat(pid); return !!s && s.state !== 'Z' }
  const groupAlive = (pgid: number) => fs.readdirSync('/proc').filter(n => /^\d+$/.test(n)).some(n => { const s = stat(n); return !!s && s.pgrp === pgid && s.state !== 'Z' })
  const wait = (ms: number) => new Promise(r => setTimeout(r, ms))

  /** Starts the wrapper around `script` (bash -c); resolves once it has printed its group. */
  async function start(limit: number, script: string, input: string | null = null) {
    const child = spawn('bash', ['-c', RUN_SH, 'markos-run', String(limit), input ?? '-', 'bash', '-c', script], { cwd: tmp, stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', b => { stdout += b })
    child.stderr.on('data', b => { stderr += b })
    const exited = new Promise<number | null>(resolve => child.on('exit', code => resolve(code)))
    const until = performance.now() + 10_000
    while (!/markos-group (\d+)/.test(stderr) && performance.now() < until) await wait(20)
    const group = Number(/markos-group (\d+)/.exec(stderr)?.[1] ?? 0)
    expect(group).toBeGreaterThan(0)
    return { child, group, exited, out: () => stdout }
  }
  const pidFile = (name: string) => path.join(tmp, name)
  const readPid = async (name: string) => {
    for (let i = 0; i < 200; i++) { try { const n = Number(readSource(pidFile(name))); if (n) return n } catch { /* not yet */ } await wait(20) }
    return 0
  }

  it('its stdin closing kills the whole group, the grandchild included, within 5 s', async () => {
    const w = await start(300, `sleep 300 & echo $! > ${pidFile('g1')}; sleep 300`)
    const grandchild = await readPid('g1')
    expect(grandchild).toBeGreaterThan(0)
    expect(groupAlive(w.group)).toBe(true)
    expect(alive(grandchild)).toBe(true)
    const closed = performance.now()
    w.child.stdin.end()
    const until = closed + 5000
    while ((groupAlive(w.group) || alive(grandchild)) && performance.now() < until) await wait(50)
    expect(groupAlive(w.group)).toBe(false)
    expect(alive(grandchild)).toBe(false)
    await w.exited
  }, 30_000)

  // Review 7b-4, S6: stdin closing before setsid has made the group (a Stop the moment the round
  // starts). The old watch tried the group once, found none, and the command ran to its time limit.
  it('stdin closed at once, before the group exists: the command still ends within 4 s, every time (10 tries)', async () => {
    for (let i = 0; i < 10; i++) {
      const file = pidFile(`s6-${i}`)
      const started = performance.now()
      const child = spawn('bash', ['-c', RUN_SH, 'markos-run', '8', '-', 'bash', '-c', `echo $$ > ${file}; exec sleep 300`], { cwd: tmp, stdio: ['ignore', 'ignore', 'ignore'] })
      const code = await new Promise<number | null>(resolve => child.on('exit', c => resolve(c)))
      expect(performance.now() - started).toBeLessThan(4000)
      expect(code).not.toBe(0)
      let cmd = 0
      try { cmd = Number(readSource(file)) } catch { /* killed before it wrote */ }
      if (cmd) {
        const until = performance.now() + 2000
        while (alive(cmd) && performance.now() < until) await wait(50)
        expect(alive(cmd)).toBe(false)
      }
    }
  }, 120_000)

  it('the command runs in its own process group, not the wrapper’s (read from /proc)', async () => {
    const w = await start(300, `echo $$ > ${pidFile('c2')}; sleep 300`)
    const cmd = await readPid('c2')
    const pgrp = (pid: number) => stat(pid)!.pgrp
    expect(pgrp(cmd)).toBe(w.group)
    expect(pgrp(w.child.pid!)).not.toBe(w.group)
    w.child.stdin.end()
    await w.exited
  }, 30_000)

  it('the time limit ends a command that ignores TERM: timeout --kill-after sends KILL (exit 137)', async () => {
    const started = performance.now()
    const w = await start(1, `trap '' TERM; sleep 300 & echo $! > ${pidFile('g3')}; while :; do sleep 1; done`)
    const grandchild = await readPid('g3')
    expect(await w.exited).toBe(137)
    expect(performance.now() - started).toBeLessThan(20_000)
    const until = performance.now() + 5000
    while (alive(grandchild) && performance.now() < until) await wait(50)
    expect(alive(grandchild)).toBe(false)
  }, 40_000)

  it('the command reads its input file, never the wrapper’s own stdin', async () => {
    const input = path.join(tmp, 'prompt é.txt')
    fs.writeFileSync(input, 'the prompt\n')
    const w = await start(30, 'cat', input)
    w.child.stdin.write('not for the command\n')
    expect(await w.exited).toBe(0)
    expect(w.out()).toBe('the prompt\n')
  }, 30_000)
})
