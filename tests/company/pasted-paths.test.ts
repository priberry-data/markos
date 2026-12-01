// Slice 3b-4: with the team room gone, these are the only ways text becomes work, and each one
// marks what came from outside. A new caller fails here, so it is looked at before it ships.
//   - the Ask bar (app/api/directives): pasted ranges, a marked thread or text that repeats a
//     customer's words mark the ask and every task it becomes (lib/company/router.ts submitAsk;
//     tests/company/threads.test.ts "a pasted ask");
//   - a customer conversation pasted on the Customer team's page (app/api/customers/notes): every
//     task made from it is marked as a customer's words (tests/company/taint.test.ts);
//   - a click in Needs you: a marked card takes no one-click answer (tests/company/gap-cards.test.ts);
//   - hand-offs and moves carry their parent's marks; the night's own tasks are written by code;
//   - a repeat (Slice 4a-5, lib/company/routines.ts): made only from an unmarked ask you typed, so
//     each run's task carries your own words (tests/company/routines.test.ts refusals).
import { describe, expect, it } from 'vitest'
import { read, rel, sourceFiles } from '../ui/source'

const files = sourceFiles('lib', 'app', 'components')
const src = (f: string) => read(f).replace(/\r\n/g, '\n')
const MAKERS = /\b(createTasks|createTasksAligned|addFounderTodo|submitAsk|submitDirective|answerAsk|synthesiseNote)\(/g

describe('the ways text becomes work', () => {
  it('are the known callers, and no others', () => {
    const calls: string[] = []
    for (const f of files) {
      for (const line of src(f).split('\n')) {
        if (/^\s*(\/\/|\*)/.test(line) || /export (async )?function/.test(line)) continue
        for (const m of line.matchAll(MAKERS)) calls.push(`${rel(f)}: ${m[1]}`)
      }
    }
    expect([...new Set(calls)].sort()).toEqual([
      'app/api/customers/notes/route.ts: synthesiseNote',
      'app/api/directives/route.ts: answerAsk',
      'app/api/directives/route.ts: submitAsk',
      'lib/company/decisions.ts: addFounderTodo',
      'lib/company/decisions.ts: submitAsk',
      'lib/company/router.ts: createTasks',
      'lib/company/routines.ts: createTasks',
      'lib/engine/execs/chief-of-staff.ts: submitAsk',
      'lib/engine/execs/customers.ts: createTasks',
      'lib/engine/execs/night.ts: createTasks',
      // Hand-offs and own moves keep each row's id in its place (Slice 4b-1, keyed rows).
      'lib/engine/execs/tasks.ts: createTasksAligned',
    ])
  })

  it('the only routes that take free text into work are the Ask bar and a pasted customer conversation', () => {
    const routes = files.filter(f => rel(f).startsWith('app/api/') && new RegExp(MAKERS.source).test(src(f))).map(rel).sort()
    expect(routes).toEqual(['app/api/customers/notes/route.ts', 'app/api/directives/route.ts'])
  })

  it('a pasted customer conversation\'s tasks are marked in code, and the Ask bar\'s pasted ranges mark the ask', () => {
    const customers = src(files.find(f => rel(f) === 'lib/engine/execs/customers.ts')!)
    expect(customers).toMatch(/createTasks\(work\.map\(w => \(\{ \.\.\.w, productId, origin: 'cx', tainted: true/)
    const router = src(files.find(f => rel(f) === 'lib/company/router.ts')!)
    expect(router).toMatch(/const tainted = input\.tainted === true \|\| pasted\.length > 0 \|\| await repeatsMarkedText\(\[text\]\)/)
  })
})
