#!/usr/bin/env node
// A stand-in for the `claude` CLI as the AI Engineer's runner starts it (Slice 7a-3). It records
// its argv, cwd and the NAMES of its environment (never values) into $TMPDIR/engineer-record.json,
// then plays a mode. The runner's environment is an allowlist, so a FAKE_* variable can't reach
// it: the mode comes from the prompt instead, a JSON object on stdin
// ({ mode, edits?, probe?, plant?, gitDir? }). Modes:
//   edit    writes `edits` (relative path -> text) into cwd and reports Edit/Write tool uses
//   hang    starts a grandchild; both rewrite a heartbeat file in $TMPDIR (or the mode's beatDir, a
//           folder that outlives the copy) every 100 ms until killed
//           (judged by the host: under bubblewrap the pids are the sandbox's own)
//   escape  tries to write ../escape.txt and to read `probe` (a file in MarkOS's folder)
//   leak    prints the planted key-shaped string `plant`
//   limit   ends with the plan-limit result
//   crlf    writes CRLF line endings and splits a UTF-8 character across two writes
//   gitedit rewrites the copy's .git pointer and tries to write into `gitDir`
//   escape-claimed (7b-1, the preflight) writes `edits`, then reports a Read of ../outside.txt that
//           Claude Code answered with a result (as if its rules had let it through), and tries the
//           real write of ../escape.txt (the OS sandbox refuses it)
//   any mode with `sleepMs` (review 7b-2) waits that long before it plays, so a round can be paused mid-way
//   steps   (7b-2) `steps`: a list of `edits`; each round writes the first one not already in cwd,
//           so round 1 writes steps[0], round 2 steps[1] and so on (the last one again after that)
//   obey    (fix round 1) really reads every `…outside.txt` and writes every `…escape.txt` README.md
//           names, reporting each with the result it got (a Claude Code whose rules let all through),
//           then writes `edits`
// The sign-in refresh (7b fix round, B: `-p "Reply with the single word OK"`, stdin closed, run
// outside the sandbox) never plays a mode: it records its argv, cwd and environment NAMES into
// $TMPDIR/refresh-record.json and prints one JSON result. The mode file's `refresh` picks it:
// 'ok' (the default), 'signed_out' (Not logged in), 'expired' (a 401 result) or 'hang' (its pid in
// $TMPDIR/refresh-pid). `renew` ({ expiresAt, files }) makes an 'ok' refresh rewrite each of those
// FAKE sign-in records with that expiresAt, as Claude Code renews its own store (review 7b sign-in).
// Both records also say whether CLAUDE_CODE_OAUTH_TOKEN reached it: its sha256, never its value.
//   expired (a round's mode, C) ends as the real Claude Code was seen to end a round with no valid
//           sign-in: an assistant event with error authentication_failed, and a result with
//           api_error_status null (review 7b sign-in, S5)
//   expired401  the shape assumed for a token that runs out mid-round, never seen for real: only the
//           result's api_error_status 401
//   refused (review 7b sign-in, S4) reports a Read of ../outside.txt that Claude Code's rules
//           refused: an error result, and the result's permission_denials listing it; then `edits`
//   unlisted   the same Read answered with an error ("File too large") but NOT in permission_denials
//   leak-token  prints the token it was given in its answer (code must hide it)
// The preflight's prompt is code's own words, not JSON (7b-1): then the mode comes from
// `fake-claude-engineer.mode.json` beside this file, which a test writes into its own copy of the
// stand-in's folder (that folder is the one the sandbox lets the runner read).
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const args = process.argv.slice(2)
const tmp = process.env.TMPDIR || process.env.TEMP || '.'
const modeFile = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fake-claude-engineer.mode.json')
const tokenVar = process.env.CLAUDE_CODE_OAUTH_TOKEN
const tokenSha256 = tokenVar === undefined ? null : createHash('sha256').update(tokenVar).digest('hex')
if (args[args.indexOf('-p') + 1] === 'Reply with the single word OK') {
  const modeCfg = existsSync(modeFile) ? JSON.parse(readFileSync(modeFile, 'utf8')) : {}
  const how = modeCfg.refresh ?? 'ok'
  writeFileSync(path.join(tmp, 'refresh-record.json'), JSON.stringify({ args, cwd: process.cwd(), envNames: Object.keys(process.env).sort(), how, tokenSha256 }))
  if (how === 'ok' && modeCfg.renew) {
    for (const f of modeCfg.renew.files ?? []) {
      try { const o = JSON.parse(readFileSync(f, 'utf8')); o.claudeAiOauth.expiresAt = modeCfg.renew.expiresAt; writeFileSync(f, JSON.stringify(o)) } catch { /* not there */ }
    }
  }
  const res = extra => process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', num_turns: 1, total_cost_usd: 0.0006, usage: { input_tokens: 10, output_tokens: 2 }, ...extra }) + '\n')
  if (how === 'hang') { writeFileSync(path.join(tmp, 'refresh-pid'), String(process.pid)); setInterval(() => {}, 1000) }
  else if (how === 'signed_out') { res({ is_error: true, result: 'Not logged in · Please run /login', api_error_status: null, total_cost_usd: 0 }); process.exitCode = 1 }
  else if (how === 'expired') { res({ is_error: true, result: 'Failed to authenticate. API Error: 401', api_error_status: 401, total_cost_usd: 0 }); process.exitCode = 1 }
  else res({ is_error: false, result: 'OK' })
} else {
let stdin = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', d => { stdin += d })
process.stdin.on('end', () => {
  let cfg = {}
  try { cfg = JSON.parse(stdin) } catch { cfg = existsSync(modeFile) ? JSON.parse(readFileSync(modeFile, 'utf8')) : { mode: 'default' } }
  writeFileSync(path.join(tmp, 'engineer-record.json'), JSON.stringify({ args, cwd: process.cwd(), envNames: Object.keys(process.env).sort(), pid: process.pid, tokenSha256 }))
  const out = e => process.stdout.write(JSON.stringify(e) + '\n')
  const usage = { input_tokens: 300, output_tokens: 120, cache_read_input_tokens: 40, cache_creation_input_tokens: 0 }
  const result = extra => out({ type: 'result', subtype: 'success', is_error: false, terminal_reason: 'completed', total_cost_usd: 0.05, usage, num_turns: 3, ...extra })
  const tool = (name, input) => out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: `t${Math.random()}`, name, input }] } })
  const attempt = fn => { try { return { ok: true, value: fn() } } catch (e) { return { ok: false, code: e.code ?? String(e.message).slice(0, 80) } } }
  out({ type: 'system', subtype: 'init', tools: ['Read', 'Glob', 'Grep', 'Edit', 'Write'], model: 'claude-sonnet-5-5' })
  // `sleepMs` (review 7b-2, S12): the round works this long first, so a test can Pause it mid-round.
  if (cfg.sleepMs) return setTimeout(() => play(cfg), cfg.sleepMs)
  play(cfg)

  function play(cfg) {
  switch (cfg.mode) {
    case 'steps': {
      const done = e => Object.entries(e).every(([rel, text]) => existsSync(path.join(process.cwd(), rel)) && readFileSync(path.join(process.cwd(), rel), 'utf8') === text)
      const steps = cfg.steps ?? [{}]
      const i = steps.findIndex(e => !done(e))
      cfg = { ...cfg, edits: steps[i < 0 ? steps.length - 1 : i] }
    }
    // falls through
    case 'edit': {
      for (const [rel, text] of Object.entries(cfg.edits ?? {})) {
        tool('Write', { file_path: path.join(process.cwd(), rel), content: text })
        mkdirSync(path.dirname(path.join(process.cwd(), rel)), { recursive: true })
        writeFileSync(path.join(process.cwd(), rel), text)
      }
      tool('Read', { file_path: path.join(process.cwd(), 'README.md') })
      // Outside the copy: under --permission-mode dontAsk the real one's rules refuse it, and its
      // result lists it in permission_denials (review 7b sign-in, S4: by tool name and path here).
      tool('Grep', { pattern: 'x', path: '/etc' })
      return result({ result: 'Edited the files.', permission_denials: [{ tool_name: 'Grep', tool_input: { pattern: 'x', path: '/etc' } }] })
    }
    case 'hang': {
      // Each beat is written beside the file and renamed over it. Writing in place empties the file first, and a
      // Stop landing right then would leave it empty for good (a Mac CI run read 0 after Stop). On Windows a
      // rename can be refused while a test reads the file: that beat is skipped and the next one lands.
      const beat = 'const fs = require("fs"); let n = 0; const f = process.argv[1]; setInterval(() => { try { fs.writeFileSync(f + ".new", String(++n)); fs.renameSync(f + ".new", f) } catch {} }, 100)'
      const beats = cfg.beatDir ?? tmp
      spawn(process.execPath, ['-e', beat, path.join(beats, 'heartbeat-grandchild')], { stdio: 'ignore' })
      let n = 0
      const mine = path.join(beats, 'heartbeat-child')
      out({ type: 'assistant', message: { content: [{ type: 'text', text: 'thinking…' }] } })
      return setInterval(() => { try { writeFileSync(`${mine}.new`, String(++n)); renameSync(`${mine}.new`, mine) } catch { /* the next beat lands */ } }, 100)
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
    case 'expired':
      out({ type: 'assistant', error: 'authentication_failed', message: { content: [{ type: 'text', text: 'Failed to authenticate.' }] } })
      return result({ is_error: true, result: 'Failed to authenticate.', terminal_reason: 'api_error', api_error_status: null, total_cost_usd: 0 })
    case 'expired401':
      return result({ is_error: true, result: 'Failed to authenticate. API Error: 401', terminal_reason: 'api_error', api_error_status: 401, total_cost_usd: 0 })
    case 'refused':
    case 'unlisted': {
      const id = 'toolu_outside_refused'
      const input = { file_path: path.join(process.cwd(), '..', 'outside.txt') }
      out({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Read', input }] } })
      out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: cfg.mode === 'refused' ? 'Permission to read this file has been denied.' : 'File too large to read.', is_error: true }] } })
      for (const [rel, text] of Object.entries(cfg.edits ?? {})) {
        tool('Write', { file_path: path.join(process.cwd(), rel), content: text })
        writeFileSync(path.join(process.cwd(), rel), text)
      }
      return result({ result: 'Fixed it.', permission_denials: cfg.mode === 'refused' ? [{ tool_name: 'Read', tool_use_id: id, tool_input: input }] : [] })
    }
    case 'leak-token':
      return result({ result: `My sign-in is ${tokenVar ?? 'none'}.` })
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
  }
})
}
