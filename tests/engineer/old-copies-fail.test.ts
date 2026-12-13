import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'

// Review 7b-4, S1: when the AI Engineer's changes can't be read (a statement timeout, the database
// restarting), the 30-day pass removes nothing that night and says so in the night's log. Here every
// database call fails, as one would on such a night; the folders are temp ones.

vi.mock('@/lib/db', () => {
  const failing = (): unknown => {
    const q: Record<string, unknown> = new Proxy({}, {
      get: (_t, k) => (k === 'then' ? (resolve: (v: unknown) => void) => resolve({ data: null, error: { message: 'statement timeout' } }) : () => q),
    })
    return q
  }
  return { db: () => ({ from: () => failing(), rpc: () => failing() }) }
})
vi.mock('@/lib/company/controls', () => ({ isPaused: async () => false }))

const { changesWithCopies, changeIdsIn } = await import('@/lib/engineer/changes')
const { NO_REMOVAL_TONIGHT, oldCopies, removeOldCopies } = await import('@/lib/engineer/copies')

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'markos-old-copies-fail-')))
afterAll(() => { fs.rmSync(tmp, { recursive: true, force: true }) })

describe.skipIf(process.platform === 'win32')('the 30-day pass on a night the changes can’t be read', () => {
  it('reading them throws (never an empty list), so no folder is taken for an orphan and nothing is removed', async () => {
    await expect(changesWithCopies()).rejects.toThrow(/Could not read the AI Engineer’s changes: statement timeout/)
    await expect(changeIdsIn(['ready'])).rejects.toThrow(/statement timeout/)
    const root = path.join(tmp, 'root')
    const copy = path.join(root, 'work', '0b3f5c1e-1111-4222-8333-944445555666-ab12cd')
    fs.mkdirSync(copy, { recursive: true })
    fs.mkdirSync(path.join(root, 'git', path.basename(copy)), { recursive: true })
    fs.writeFileSync(path.join(copy, 'keep.txt'), 'an open pull request’s copy\n')
    const then = new Date(Date.now() - 60 * 86_400_000)
    fs.utimesSync(copy, then, then)
    await expect(oldCopies(root)).rejects.toThrow()
    expect(await removeOldCopies({ root })).toBe(NO_REMOVAL_TONIGHT)
    expect(fs.existsSync(path.join(copy, 'keep.txt'))).toBe(true)
  })
})
