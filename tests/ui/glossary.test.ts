// Plain words on founder-facing screens (design §9 "Words you meet"). Reads the words a
// screen can show (JSX text and string literals) with the TypeScript compiler. The scope
// grows with each step of Slice 2.
import { createHash } from 'node:crypto'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { join } from 'node:path'
import { repo } from './pages'
import { read, rel, sourceFiles } from './source'
import { problems } from './plain-words'
import { RENDERED_ELSEWHERE } from './pages'

const SCOPE_DIRS = ['components/shell', 'app/(dashboard)/asks', 'components/asks', 'lib/ui', 'components/today', 'components/what-happened', 'app/(dashboard)/what-happened', 'components/team', 'app/(dashboard)/team/more', 'components/settings', 'app/(dashboard)/settings']
// The team pages themselves; the seat views under them moved unchanged and join later.
// The morning brief email's template and its confirm page (Slice 2 step 5).
const SCOPE_FILES = ['lib/engine/execs/inbox.ts', 'app/(dashboard)/team/page.tsx', 'app/(dashboard)/team/[seat]/page.tsx', 'app/(dashboard)/team/[seat]/layout.tsx', 'lib/company/brief-email.ts', 'lib/company/price-text.ts', 'lib/company/price.ts', 'app/brief-email/confirm/page.tsx',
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
    }
    return false
  }
  const visit = (node: ts.Node) => {
    let text: string | null = null
    if (ts.isJsxText(node)) text = node.getText(sf).trim()
    else if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) text = node.text
    else if (ts.isTemplateExpression(node)) text = [node.head.text, ...node.templateSpans.map(s => s.literal.text)].join(' … ')
    if (text && !pathLike(text) && !skipped(node)) out.push(text)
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
      const s = \`Open \${n} PR\``)
    expect(got).toEqual(['Write the spec', 'and the runtime', 'Open  …  PR'])
    expect(got.flatMap(problems)).toEqual(['\\bspec\\b', '\\bruntime\\b', '\\bPR\\b'])
    expect(problems('Open the pull request (PR) on GitHub')).toEqual([])
    expect(problems('Level L2 approval')).toEqual(['\\bL[0-4]\\b'])
    expect(problems('a special price, pr-friendly')).toEqual([])
  })

  it('founder-facing text in scope uses none of the banned words', () => {
    expect(files.length).toBeGreaterThan(5)
    const found = files.flatMap(f => shownText(f, read(f)).flatMap(t => problems(t).map(p => `${rel(f)}: "${t}" (${p})`)))
    expect(found).toEqual([])
  })

  it('names no other product, in text or comments', () => {
    const word = (w: string) => createHash('sha256').update(w).digest('hex')
    const found = files.flatMap(f => (read(f).toLowerCase().match(/[a-z0-9]+/g) ?? []).filter(w => OTHER_PRODUCTS.has(word(w))).map(() => rel(f)))
    expect(found).toEqual([])
  })
})
