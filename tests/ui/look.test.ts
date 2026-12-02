// The look (design §9 Look) on the screens Slice 2 rebuilt: text at 12px or larger, no
// uppercase labels, no faint text, a breathing dot instead of spinners, colours only from the
// theme tokens, and a visible focus ring.
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { repo } from './pages'
import { read, rel, sourceFiles } from './source'
import { lookProblems } from './look-rules'
import { RENDERED_ELSEWHERE } from './pages'

// Every folder Slice 2 rebuilt so far (the glossary's scope, without lib/ui).
const SCOPE_DIRS = ['components/settings', 'app/(dashboard)/settings', 'components/shell', 'app/(dashboard)/asks', 'components/today', 'components/what-happened', 'app/(dashboard)/what-happened', 'components/team', 'app/(dashboard)/team/more', 'app/(dashboard)/team/add']
// The team pages, and pieces Settings or the product list show though they live elsewhere.
const SCOPE_FILES = ['app/brief-email/confirm/page.tsx', 'app/(dashboard)/products/page.tsx', 'components/engine/your-ai.tsx', 'app/(dashboard)/team/page.tsx', 'app/(dashboard)/team/[seat]/page.tsx', 'app/(dashboard)/team/[seat]/layout.tsx',
  // Everything the new screens render from older folders: the shell's layout and safety controls,
  // Today's Run now / Stop, the ask page's refresher, and Review with its cards.
  ...RENDERED_ELSEWHERE]

// The Ask bar's text box draws its focus on the whole bar instead (focus-within:border-mk-accent).
// <main> is the skip link's target, not a control: it takes focus only so the next Tab starts there.
const ALLOWED = new Set([
  'components/shell/ask-bar.tsx: keep the focus ring for keyboard users: focus:outline-none',
  'app/(dashboard)/layout.tsx: keep the focus ring for keyboard users: focus:outline-none',
])

/** Code without comments: a comment may say "no spinners" without breaking the rule. */
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')

const files = [...sourceFiles(...SCOPE_DIRS), ...SCOPE_FILES.map(f => join(repo, f))]

describe('the look', () => {
  it('catches what it should, and leaves anchors and tokens alone', () => {
    expect(lookProblems('className="text-[11px] uppercase text-mk-faint"')).toHaveLength(3)
    expect(lookProblems('<Loader2 className="animate-spin" /> text-mk-accent color: #6c63ff')).toHaveLength(3)
    expect(lookProblems('text-mk-accent-soft bg-mk-accent hover:bg-mk-accent-strong href="#backups" href="#advanced" text-xs')).toEqual([])
  })

  it('the rebuilt screens follow it', () => {
    expect(files.length).toBeGreaterThan(10)
    const found = files.flatMap(f => lookProblems(code(read(f))).map(p => `${rel(f)}: ${p}`)).filter(p => !ALLOWED.has(p))
    expect(found).toEqual([])
  })
})
