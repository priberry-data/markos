#!/usr/bin/env node
// The router's accuracy on a real AI: a manual run, not CI.
//
//   node scripts/router-eval.mjs [model]        model defaults to claude-code:sonnet
//
// It runs tests/company/router-eval.live.test.ts on the test database (scripts/test-db.mjs must
// be set up, as for `npm test`), sends the 30 asks in tests/company/router-eval.json through the
// router's call and the code rules after it, and prints how many it got right. Only an AI that
// needs no saved key in a test process can be scored (Claude Code, Ollama). The release bar is
// 27 of 30. Record the score privately: never in a PR, the README or the site.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const model = process.argv[2] || 'claude-code:sonnet'
if (!/^(claude-code|ollama|openai-compat|gemini|anthropic):\S+$/.test(model)) {
  console.error(`Not a model MarkOS knows: ${model} (try claude-code:sonnet or ollama:qwen3:8b)`)
  process.exit(2)
}
const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'markos-router-eval-')), 'result.json')
const r = spawnSync(process.execPath, [path.join(root, 'node_modules', 'vitest', 'vitest.mjs'), 'run', 'tests/company/router-eval.live.test.ts'], {
  cwd: root, stdio: 'inherit', env: { ...process.env, MARKOS_ROUTER_EVAL: model, MARKOS_ROUTER_EVAL_OUT: out },
})
if (!fs.existsSync(out)) {
  console.error('The eval did not finish; nothing was scored.')
  process.exit(r.status || 1)
}
const res = JSON.parse(fs.readFileSync(out, 'utf8'))
for (const c of res.results.filter(x => !x.ok)) {
  console.log(`  missed #${c.id}: decided ${c.kind}${c.seats.length ? ` → ${c.seats.join(', ')}` : ''}${c.gaps.length ? ` (gaps: ${c.gaps.join(', ')})` : ''}${c.error ? ` — ${c.error}` : ''}`)
}
console.log(`\nRouter eval on ${res.model}: ${res.passed}/${res.total}${res.passed >= 27 ? ' (meets the 27/30 bar)' : ' (below the 27/30 bar)'}`)
process.exit(res.passed >= 27 ? 0 : 1)
