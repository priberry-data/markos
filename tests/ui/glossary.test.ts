// Plain words on founder-facing screens (design §9 "Words you meet"). Reads the words a
// screen can show (JSX text and string literals) with the TypeScript compiler. Slice 3b-7: the
// scope is every screen (app/, components/, lib/ui/) plus the founder-facing strings lib/company
// writes: prices, decisions, gap cards and the morning email.
import { createHash } from 'node:crypto'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { join } from 'node:path'
import { repo } from './pages'
import { read, rel, sourceFiles } from './source'
import { problems, TOKEN_WORD } from './plain-words'
import { RENDERED_ELSEWHERE } from './pages'
import { AGENTS, AGENT_KEYS } from '@/lib/llm/models'
import { plainRole } from '@/lib/ui/seats'

const SCOPE_DIRS = ['app', 'components', 'lib/ui']
const SCOPE_FILES = ['lib/engine/execs/inbox.ts', 'lib/company/brief-email.ts', 'lib/company/price-text.ts', 'lib/company/price.ts',
  // Slice 4a: the switch's refusals and the AI's place.
  'lib/company/local.ts', 'lib/company/privacy.ts', 'lib/company/faults.ts', 'lib/company/ai-test.ts',
  'lib/company/decisions.ts', 'lib/company/gaps.ts',
  // Slice 5b: search results' words.
  'lib/company/search.ts', 'lib/company/onboarding.ts', 'lib/company/onboarding-text.ts',
  // Slice 5b-4 and 5b-5: the limit's lines and the Monday page.
  'lib/company/planner.ts', 'lib/company/week.ts',
  // Slice 6a-3: the hire and trial cards' words and the roles.
  'lib/company/hiring.ts', 'lib/company/templates.ts',
  // Slice 6a-5: the scorecard's words.
  'lib/company/scorecard.ts',
  // Slice 7c-1: the calendar file's errors and the lines it shows in Settings.
  'lib/company/calendar-file.ts',
  // Slice 7c-4: what the team remembers: the card's title, its sources and its refusals.
  'lib/company/memory.ts',
  // Fix round 1 (review F14): Plausible's refusals, the Connect toast, the panel's lines and the model rows' refusal.
  'lib/company/key-shapes.ts', 'lib/company/connections.ts', 'lib/company/connectors/snapshots.ts', 'lib/company/seats.ts',
  // Everything the new screens render from older folders (tests/ui/pages.ts).
  ...RENDERED_ELSEWHERE]

// Names of other products are kept out of the app. Stored as sha256 of the lowercase
// word, so this file doesn't spell them either.
const OTHER_PRODUCTS = new Set([
  '670d47ccb9a6cdef180e87d03ef6a3b783c771ecac19fb76c3ba5551ab369da8',
])

const SKIP_ATTRS = new Set(['className', 'href', 'key', 'id', 'htmlFor', 'type', 'rel', 'target', 'aria-hidden', 'aria-describedby', 'aria-labelledby', 'role'])
// Database and URL plumbing: never shown.
const SKIP_CALLS = new Set(['from', 'select', 'eq', 'neq', 'in', 'not', 'order', 'is', 'gte', 'lte', 'import', 'require', 'getElementById', 'addEventListener', 'removeEventListener', 'startsWith', 'split', 'replace'])
const pathLike = (s: string) => /^(\/|\.\.?\/|@\/|https?:|#)/.test(s) || (/^[\w.-]*(\/[\w.:[\]-]*)+$/.test(s) && !/\s/.test(s))
// A column list ("id, question, tainted"): database plumbing, never shown.
const columnList = (s: string) => /^[a-z_*]+(\s*,\s*[a-z_*]+)+$/.test(s)

/** The words a file can put on screen. */
function shownText(fileName: string, source: string): string[] {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, fileName.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const out: string[] = []
  const skipped = (node: ts.Node): boolean => {
    for (let p = node.parent; p; p = p.parent) {
      if (ts.isImportDeclaration(p) || ts.isExportDeclaration(p)) return true
      if (ts.isJsxAttribute(p) && SKIP_ATTRS.has(p.name.getText(sf))) return true
      if (ts.isCallExpression(p) && ts.isPropertyAccessExpression(p.expression) && SKIP_CALLS.has(p.expression.name.text) && p.arguments.some(a => a.pos <= node.pos && node.end <= a.end)) return true
      if (ts.isCallExpression(p) && ts.isIdentifier(p.expression) && SKIP_CALLS.has(p.expression.text)) return true
      if (ts.isPropertyAssignment(p) && p.name.pos <= node.pos && node.end <= p.name.end) return true
      // Types (Pick<Row, 'tainted'>) are never shown.
      if (ts.isLiteralTypeNode(p) || ts.isTypeReferenceNode(p) || ts.isUnionTypeNode(p)) return true
    }
    return false
  }
  const visit = (node: ts.Node) => {
    let text: string | null = null
    if (ts.isJsxText(node)) text = node.getText(sf).trim()
    else if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) text = node.text
    else if (ts.isTemplateExpression(node)) text = [node.head.text, ...node.templateSpans.map(s => s.literal.text)].join(' … ')
    if (text && !pathLike(text) && !columnList(text) && !skipped(node)) out.push(text)
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return out
}


const files = [...sourceFiles(...SCOPE_DIRS), ...SCOPE_FILES.map(f => join(repo, f))]
  .filter((f, i, all) => all.indexOf(f) === i)

describe('plain words', () => {
  it('reads JSX text and strings, but not class names, links or imports', () => {
    const got = shownText('x.tsx', `import a from 'spec'
      const t = <p className="PR spec" href="/spec">Write the spec <b>{'and the runtime'}</b></p>
      const q = db.from('evals').select('spec')
      const s = \`Open \${n} PR\`
      const COLS = 'id, question, tainted'
      type P = Pick<Row, 'tainted'>`)
    expect(got).toEqual(['Write the spec', 'and the runtime', 'Open  …  PR'])
    expect(got.flatMap(problems)).toEqual(['\\bspec\\b', '\\bruntime\\b', '\\bPR\\b'])
    expect(problems('Open the pull request (PR) on GitHub')).toEqual([])
    expect(problems('Level L2 approval')).toEqual(['\\bL[0-4]\\b'])
    expect(problems('a special price, pr-friendly')).toEqual([])
  })

  it('founder-facing text in scope uses none of the banned words', () => {
    expect(files.length).toBeGreaterThan(5)
    // Every screen is in scope (3b-7).
    for (const f of ['app/(dashboard)/team/[seat]/pr/page.tsx', 'components/engine/product-form.tsx', 'lib/company/gaps.ts', 'components/review/checked-panel.tsx', 'components/review/keys.tsx', 'lib/ui/review-keys.ts']) expect(files.map(rel), f).toContain(f)
    const found = files.flatMap(f => shownText(f, read(f)).flatMap(t => problems(t).map(p => `${rel(f)}: "${t}" (${p})`)))
    expect(found).toEqual([])
  })

  it('the AI Engineer’s screens are in scope, and "token" shows only on Settings’ screens (7b-2)', () => {
    for (const f of ['components/engineer/change-card.tsx', 'app/(dashboard)/team/ai_engineer/change/[id]/page.tsx', 'lib/ui/code-change.ts']) expect(files.map(rel), f).toContain(f)
    // faults.ts says how long an AI's context is ("tokens long"): a length, not a key. key-shapes.ts
    // and connections.ts are Settings → Outside connections' Connect lines (fix round 1, F14).
    const found = files.filter(f => !/settings/.test(rel(f)) && !['lib/company/faults.ts', 'lib/company/key-shapes.ts', 'lib/company/connections.ts'].includes(rel(f))).flatMap(f => shownText(f, read(f)).filter(t => TOKEN_WORD.test(t)).map(t => `${rel(f)}: "${t}"`))
    expect(found).toEqual([])
  })

  it('the seat titles Settings shows (written in lib/llm, which stays as it is) read in plain words', () => {
    expect(AGENT_KEYS.map(k => plainRole(AGENTS[k].title)).flatMap(problems)).toEqual([])
    expect(read(join(repo, 'lib/ui/settings-view.ts'))).toContain('title: plainRole(AGENTS[k].title)')
  })

  it('names no other product, in text or comments', () => {
    const word = (w: string) => createHash('sha256').update(w).digest('hex')
    const found = files.flatMap(f => (read(f).toLowerCase().match(/[a-z0-9]+/g) ?? []).filter(w => OTHER_PRODUCTS.has(word(w))).map(() => rel(f)))
    expect(found).toEqual([])
  })
})
