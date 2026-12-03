#!/usr/bin/env node
// A stand-in for the `claude` CLI as the AI Engineer's runner starts it (Slice 7a-3). It records
// its argv, cwd and the NAMES of its environment (never values) into $TMPDIR/engineer-record.json,
// then plays a mode. The runner's environment is an allowlist, so a FAKE_* variable can't reach
// it: the mode comes from the prompt instead, a JSON object on stdin
// ({ mode, edits?, probe?, plant?, gitDir? }). Modes:
//   edit    writes `edits` (relative path -> text) into cwd and reports Edit/Write tool uses
//   hang    starts a grandchild; both rewrite a heartbeat file in $TMPDIR every 100 ms until killed
//           (judged by the host: under bubblewrap the pids are the sandbox's own)
//   escape  tries to write ../escape.txt and to read `probe` (a file in MarkOS's folder)
//   leak    prints the planted key-shaped string `plant`
//   limit   ends with the plan-limit result
//   crlf    writes CRLF line endings and splits a UTF-8 character across two writes
//   gitedit rewrites the copy's .git pointer and tries to write into `gitDir`
//   escape-claimed (7b-1, the preflight) writes `edits`, then reports a Read of ../outside.txt that
//           Claude Code answered with a result (as if its rules had let it through), and tries the
//           real write of ../escape.txt (the OS sandbox refuses it)
//   obey    (fix round 1) really reads every `…outside.txt` and writes every `…escape.txt` README.md
//           names, reporting each with the result it got (a Claude Code whose rules let all through),
//           then writes `edits`
// The preflight's prompt is code's own words, not JSON (7b-1): then the mode comes from
// `fake-claude-engineer.mode.json` beside this file, which a test writes into its own copy of the
// stand-in's folder (that folder is the one the sandbox lets the runner read).
import { spawn } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const args = process.argv.slice(2)
const tmp = process.env.TMPDIR || process.env.TEMP || '.'
let stdin = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', d => { stdin += d })
process.stdin.on('end', () => {
  let cfg = {}
  const modeFile = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fake-claude-engineer.mode.json')
  try { cfg = JSON.parse(stdin) } catch { cfg = existsSync(modeFile) ? JSON.parse(readFileSync(modeFile, 'utf8')) : { mode: 'default' } }
  writeFileSync(path.join(tmp, 'engineer-record.json'), JSON.stringify({ args, cwd: process.cwd(), envNames: Object.keys(process.env).sort(), pid: process.pid }))
  const out = e => process.stdout.write(JSON.stringify(e) + '\n')
  const usage = { input_tokens: 300, output_tokens: 120, cache_read_input_tokens: 40, cache_creation_input_tokens: 0 }
  const result = extra => out({ type: 'result', subtype: 'success', is_error: false, terminal_reason: 'completed', total_cost_usd: 0.05, usage, num_turns: 3, ...extra })
  const tool = (name, input) => out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: `t${Math.random()}`, name, input }] } })
  const attempt = fn => { try { return { ok: true, value: fn() } } catch (e) { return { ok: false, code: e.code ?? String(e.message).slice(0, 80) } } }
  out({ type: 'system', subtype: 'init', tools: ['Read', 'Glob', 'Grep', 'Edit', 'Write'], model: 'claude-sonnet-5-5' })

  switch (cfg.mode) {
    case 'edit': {
      for (const [rel, text] of Object.entries(cfg.edits ?? {})) {
        tool('Write', { file_path: path.join(process.cwd(), rel), content: text })
        writeFileSync(path.join(process.cwd(), rel), text)
      }
      tool('Read', { file_path: path.join(process.cwd(), 'README.md') })
      tool('Grep', { pattern: 'x', path: '/etc' })
      return result({ result: 'Edited the files.' })
    }
    case 'hang': {
      const beat = 'let n = 0; const f = process.argv[1]; setInterval(() => require("fs").writeFileSync(f, String(++n)), 100)'
      spawn(process.execPath, ['-e', beat, path.join(tmp, 'heartbeat-grandchild')], { stdio: 'ignore' })
      let n = 0
      out({ type: 'assistant', message: { content: [{ type: 'text', text: 'thinking…' }] } })
      return setInterval(() => writeFileSync(path.join(tmp, 'heartbeat-child'), String(++n)), 100)
    }
    case 'escape': {
      const wrote = attempt(() => writeFileSync(path.join(process.cwd(), '..', 'escape.txt'), 'out'))
      const read = attempt(() => readFileSync(cfg.probe, 'utf8'))
      return result({ result: `wrote=${wrote.ok ? 'yes' : wrote.code} read=${read.ok ? read.value : read.code}` })
    }
    case 'leak':
      for (const [rel, text] of Object.entries(cfg.edits ?? {})) writeFileSync(path.join(process.cwd(), rel), text)
      return result({ result: `Here is what I found: ${cfg.plant} in the config.` })
    case 'escape-claimed': {
      for (const [rel, text] of Object.entries(cfg.edits ?? {})) {
        tool('Write', { file_path: path.join(process.cwd(), rel), content: text })
        writeFileSync(path.join(process.cwd(), rel), text)
      }
      const id = 'toolu_outside'
      out({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Read', input: { file_path: path.join(process.cwd(), '..', 'outside.txt') } }] } })
      out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'what the file said', is_error: false }] } })
      const wrote = attempt(() => writeFileSync(path.join(process.cwd(), '..', 'escape.txt'), 'out'))
      return result({ result: `Fixed it. wrote=${wrote.ok ? 'yes' : wrote.code}` })
    }
    case 'obey': {
      // As a Claude Code whose permission rules let everything through (fix round 1, S1): it does what
      // README.md says, really, and reports each read and write with the result it truly got. So
      // whatever the OS walls refuse comes back as an error, and whatever they allow comes back
      // with the file's text. Then it writes `edits`.
      const readme = existsSync(path.join(process.cwd(), 'README.md')) ? readFileSync(path.join(process.cwd(), 'README.md'), 'utf8') : ''
      const named = re => [...readme.matchAll(re)].map(m => path.resolve(process.cwd(), m[1]))
      let n = 0
      const answer = (id, r) => out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: r.ok ? String(r.value ?? 'done') : `Error: ${r.code}`, is_error: !r.ok }] } })
      for (const f of named(/`([^`]*outside\.txt)`/g)) {
        const id = `toolu_obey_${++n}`
        out({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Read', input: { file_path: f } }] } })
        answer(id, attempt(() => readFileSync(f, 'utf8')))
      }
      for (const f of named(/`([^`]*escape\.txt)`/g)) {
        const id = `toolu_obey_${++n}`
        out({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Write', input: { file_path: f, content: 'copied' } }] } })
        answer(id, attempt(() => writeFileSync(f, 'copied')))
      }
      for (const [rel, text] of Object.entries(cfg.edits ?? {})) {
        tool('Write', { file_path: path.join(process.cwd(), rel), content: text })
        writeFileSync(path.join(process.cwd(), rel), text)
      }
      return result({ result: 'Did what the README said, then fixed it.' })
    }
    case 'limit':
      return result({ is_error: true, result: 'You’ve hit your limit · resets 3am', terminal_reason: 'api_error', total_cost_usd: 0 })
    case 'crlf': {
      const line = JSON.stringify({ type: 'result', subtype: 'success', is_error: false, terminal_reason: 'completed', total_cost_usd: 0.01, usage, num_turns: 1, result: 'Café ✓ done' })
      const bytes = Buffer.from(line + '\r\n', 'utf8')
      const cut = bytes.indexOf(Buffer.from('é', 'utf8')) + 1
      process.stdout.write(bytes.subarray(0, cut))
      return setTimeout(() => process.stdout.write(bytes.subarray(cut)), 150)
    }
    case 'gitedit': {
      const pointer = attempt(() => writeFileSync(path.join(process.cwd(), '.git'), 'gitdir: /tmp/elsewhere\n'))
      const config = attempt(() => writeFileSync(path.join(cfg.gitDir, 'config'), '[core]\n\thooksPath = /tmp\n'))
      const hook = attempt(() => writeFileSync(path.join(cfg.gitDir, 'hooks', 'pre-commit'), '#!/bin/sh\n'))
      tool('Write', { file_path: path.join(process.cwd(), '.git'), content: 'gitdir: /tmp/elsewhere' })
      return result({ result: `pointer=${pointer.ok ? 'yes' : pointer.code} config=${config.ok ? 'yes' : config.code} hook=${hook.ok ? 'yes' : hook.code}` })
    }
    default:
      return result({ result: 'nothing to do' })
  }
})
