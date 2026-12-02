import { describe, expect, it } from 'vitest'
import path from 'node:path'
import { readSource } from '../source'

// A passing network hiccup (GitHub answering a 502, the npm registry dropping a connection) must not
// fail an install, on a person's computer or on CI. Each download is tried three times.
const repo = path.join(__dirname, '../..')
const src = (f: string) => readSource(path.join(repo, f))

describe('installs survive a passing network problem', () => {
  it('npm install is tried three times on Mac, Linux and Windows', () => {
    for (const f of ['install.sh', 'scripts/install-mac.sh']) {
      expect(src(f), f).toMatch(/until npm install [^\n]*; do\n[^\n]*"\$n" -ge 3/)
    }
    expect(src('install.ps1')).toMatch(/while \(\$true\) \{\n\s*& npm install[\s\S]*?if \(\$tries -ge 3\)/)
  })

  it('the one-liners download into a file with three tries, never a half download into tar', () => {
    const sh = src('site/install.sh')
    expect(sh).not.toMatch(/curl[^\n]*\|\s*tar/)
    expect(sh).toMatch(/until curl -fsSL [^\n]*-o "\$TGZ"; do\n[^\n]*"\$n" -ge 3/)
    expect(src('site/install.ps1')).toMatch(/if \(\$tries -ge 3\) \{ throw \}/)
  })

  it('CI installs its packages with three tries in every workflow', () => {
    for (const f of ['ci.yml', 'mac-arm.yml', 'provider-check.yml']) {
      const y = src(`.github/workflows/${f}`)
      expect(y, f).not.toMatch(/- run: npm ci/)
      expect(y, f).toMatch(/for n in 1 2 3; do npm ci --no-audit --no-fund && exit 0;/)
    }
  })
})
