import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import postgres from 'postgres'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { freeBytes, LOW_DISK, lowDisk, MIN_FREE_BYTES, oldCopies, removeOldCopies, setDiskFreeForTests } from '@/lib/engineer/copies'
import { NOT_A_COPY, removeCopy } from '@/lib/engineer/copy'
import { getChange } from '@/lib/engineer/changes'
import { startAgainClick } from '@/lib/engineer/actions'
import { AGED_OUT_TITLE, changeCard } from '@/lib/ui/code-change'
import { readSource } from '../source'

// Slice 7b-4, the rest of D116 (coordinator ruling, 13 Dec 2026):
//   - a copy with no open pull request goes after 30 days, in the night's "Read connections" step;
//   - a run is refused when the disk that holds the copies has under 2 GB free (run.test.ts checks
//     the refusal in runNext; here the reading and the threshold);
//   - nothing outside <root>/work/<id> and <root>/git/<id> is ever removed: lstat and the real path,
//     as review 7b-2's B1 guard, with links in every place one could be.
// "Outside" is always a fresh temp folder with a file in it, never a real one.

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'markos-old-copies-')))
const DAY = 86_400_000
let sql: ReturnType<typeof postgres>
let n = 0

beforeAll(() => { sql = postgres(process.env.MARKOS_TEST_DB_URL!, { max: 1, onnotice: () => {} }) })
afterEach(async () => {
  setDiskFreeForTests(null)
  await sql`delete from code_changes where founder_words like 'TEST: d116%'`
})
afterAll(async () => {
  await sql.end()
  fs.rmSync(tmp, { recursive: true, force: true })
})

/** A fresh Engineer root for one test. */
function newRoot(): string {
  const root = path.join(tmp, `root-${++n}`)
  fs.mkdirSync(path.join(root, 'work'), { recursive: true })
  fs.mkdirSync(path.join(root, 'git'), { recursive: true })
  return root
}
/** A folder holding a file, standing in for something that must never be removed. */
function outside(name: string): string {
  const dir = path.join(tmp, `${name}-${++n}`)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'keep.txt'), 'keep me\n')
  return dir
}
const kept = (dir: string) => fs.existsSync(path.join(dir, 'keep.txt'))
// On Windows the copies are removed and measured inside WSL2: tests/engineer/wsl.test.ts checks
// that through the stand-in wsl.exe; these check the Mac and Linux path.
const winReason = process.platform === 'win32' ? 'Windows: copies are removed and measured inside WSL2 (tests/engineer/wsl.test.ts)' : ''
const linkFolder = (target: string, at: string) => fs.symlinkSync(target, at, process.platform === 'win32' ? 'junction' : 'dir')

/** A change in `state`, last moved `days` ago, naming the copy <root>/work/<its id>-<suffix>; its folders made. */
async function changeWithCopy(root: string, state: string, days: number, o: { make?: boolean } = {}): Promise<{ id: string; copy: string; work: string; gitDir: string }> {
  const at = new Date(Date.now() - days * DAY).toISOString()
  const [row] = await sql`insert into code_changes (source, state, founder_words, created_at, updated_at) values ('ask', ${state}, ${`TEST: d116 ${state} ${days}`}, ${at}, ${at}) returning id`
  const copy = `${row.id}-ab12cd`
  const work = path.join(root, 'work', copy)
  const gitDir = path.join(root, 'git', copy)
  await sql`update code_changes set copy_path = ${work}, updated_at = ${at} where id = ${row.id}`
  if (o.make !== false) {
    fs.mkdirSync(path.join(work, 'src'), { recursive: true })
    fs.writeFileSync(path.join(work, 'src', 'a.js'), 'x\n')
    fs.mkdirSync(gitDir, { recursive: true })
    fs.writeFileSync(path.join(gitDir, 'HEAD'), 'ref: refs/heads/main\n')
  }
  return { id: row.id as string, copy, work, gitDir }
}
const copyPathOf = async (id: string) => ((await sql`select copy_path from code_changes where id = ${id}`)[0]?.copy_path ?? null) as string | null

describe.skipIf(!!winReason)(`a copy with no open pull request goes after 30 days (D116)${winReason ? ` (skipped: ${winReason})` : ''}`, () => {
  it('a copy 31 days old with no pull request is removed; one with an open pull request, and one 29 days old, are kept', async () => {
    const root = newRoot()
    const old = await changeWithCopy(root, 'ready', 31)
    const openPr = await changeWithCopy(root, 'opened', 31)
    const young = await changeWithCopy(root, 'refused', 29)
    const listed = (await oldCopies(root)).map(c => c.changeId)
    expect(listed).toContain(old.id)
    expect(listed).not.toContain(openPr.id)
    expect(listed).not.toContain(young.id)

    expect(await removeOldCopies({ root })).toBe('1 copy of the AI Engineer’s over 30 days old removed')
    expect(fs.existsSync(old.work)).toBe(false)
    expect((await getChange(old.id))?.state).toBe('stale')
    expect(fs.existsSync(old.gitDir)).toBe(false)
    expect(await copyPathOf(old.id)).toBeNull()
    for (const c of [openPr, young]) {
      expect(fs.existsSync(path.join(c.work, 'src', 'a.js'))).toBe(true)
      expect(fs.existsSync(c.gitDir)).toBe(true)
      expect(await copyPathOf(c.id)).toBe(c.work)
    }
  })

  it('a running change’s copy is never removed, however old; nor one that is being opened', async () => {
    const root = newRoot()
    const running = await changeWithCopy(root, 'running', 40)
    const opening = await changeWithCopy(root, 'opening', 40)
    expect(await oldCopies(root)).toEqual([])
    expect(await removeOldCopies({ root })).toBe('No copy over 30 days old')
    expect(fs.existsSync(running.work) && fs.existsSync(opening.work)).toBe(true)
  })

  // Review 7b-4, S8.
  it('a ready card whose copy goes after 30 days leaves Ready: it says so, and offers Start again or No', async () => {
    const root = newRoot()
    const ready = await changeWithCopy(root, 'ready', 31)
    await removeOldCopies({ root })
    expect(fs.existsSync(ready.work) || fs.existsSync(ready.gitDir)).toBe(false)
    const row = (await getChange(ready.id))!
    expect(row).toMatchObject({ state: 'stale', copy_path: null })
    expect(row.flags?.aged_out).toBe(true)
    const card = changeCard(row)
    expect(card.title).toBe(AGED_OUT_TITLE)
    expect(card.buttons).toEqual(['start_again', 'no'])
    expect(card.buttons).not.toContain('open_pr')
    expect(await startAgainClick(ready.id)).toEqual({ ok: true })
    const back = (await getChange(ready.id))!
    expect(back).toMatchObject({ state: 'queued', copy_path: null })
    expect(back.flags?.aged_out).toBeUndefined()
    expect((await startAgainClick(ready.id)).ok).toBe(false)
  })

  // Review 7b-4, S1: every row is read, never a list cut off at 500.
  it('with more than 500 changes naming copies, none of their folders is taken for an orphan', async () => {
    const root = newRoot()
    const at = new Date(Date.now() - 10 * DAY).toISOString()
    const rows = await sql`insert into code_changes (source, state, founder_words, created_at, updated_at) select 'ask', 'refused', 'TEST: d116 page', ${at}, ${at} from generate_series(1, 520) returning id`
    await sql`update code_changes set copy_path = ${path.join(root, 'work')} || '/' || id || '-pg0001', updated_at = ${at} where founder_words = 'TEST: d116 page'`
    const then = new Date(Date.now() - 40 * DAY)
    for (const r of rows) { const d = path.join(root, 'work', `${r.id}-pg0001`); fs.mkdirSync(d); fs.utimesSync(d, then, then) }
    expect(await oldCopies(root)).toEqual([])
    await removeOldCopies({ root })
    expect(rows.filter(r => !fs.existsSync(path.join(root, 'work', `${r.id}-pg0001`)))).toEqual([])
  }, 60_000)

  it('a folder named for a change that is queued, running, ready, opening or opened is never an orphan, however old', async () => {
    const root = newRoot()
    const ready = await changeWithCopy(root, 'ready', 10)
    const earlier = path.join(root, 'work', `${ready.id}-0ld0ne`)
    fs.mkdirSync(earlier)
    fs.writeFileSync(path.join(earlier, 'keep.txt'), 'keep me\n')
    const then = new Date(Date.now() - 40 * DAY)
    fs.utimesSync(earlier, then, then)
    expect(await oldCopies(root)).toEqual([])
    await removeOldCopies({ root })
    expect(kept(earlier)).toBe(true)
  })

  it('a folder in <root>/work that no change names goes by its own age', async () => {
    const root = newRoot()
    const stale = path.join(root, 'work', 'orphan-old')
    const fresh = path.join(root, 'work', 'orphan-new')
    for (const d of [stale, fresh]) { fs.mkdirSync(d); fs.writeFileSync(path.join(d, 'f'), 'x') }
    const then = new Date(Date.now() - 31 * DAY)
    fs.utimesSync(stale, then, then)
    expect((await oldCopies(root)).map(c => c.id)).toEqual(['orphan-old'])
    await removeOldCopies({ root })
    expect(fs.existsSync(stale)).toBe(false)
    expect(fs.existsSync(path.join(fresh, 'f'))).toBe(true)
  })

  it('the night’s "Read connections" step runs it, whether or not a product has a connection', () => {
    const night = readSource(path.resolve(__dirname, '../../lib/engine/execs/night.ts'))
    expect(night).toContain('const old = await copies.oldCopies().catch(() => null)')
    expect(night).toContain("if (old === null || old.length) await step('Read connections · old copies', () => copies.removeOldCopies())")
    // Outside the per-product loop, which only visits products with a connection.
    const loop = night.indexOf('for (const p of withConnections)')
    const sweep = night.indexOf("'Read connections · old copies'")
    expect(loop).toBeGreaterThan(0)
    expect(night.slice(loop, sweep)).toMatch(/\n {6}\}\n/)
  })
})

describe.skipIf(!!winReason)(`nothing outside <root>/work/<id> and <root>/git/<id> is ever removed (lstat and the real path)${winReason ? ` (skipped: ${winReason})` : ''}`, () => {
  it('<root>/work is a link to another folder: the old copy “inside” it is not removed', async () => {
    const root = newRoot()
    const away = outside('away-work')
    const c = await changeWithCopy(root, 'ready', 31, { make: false })
    fs.rmSync(path.join(root, 'work'), { recursive: true })
    linkFolder(away, path.join(root, 'work'))
    fs.mkdirSync(path.join(away, c.copy))
    fs.writeFileSync(path.join(away, c.copy, 'keep.txt'), 'keep me\n')
    fs.mkdirSync(c.gitDir, { recursive: true })
    await removeOldCopies({ root })
    expect(kept(path.join(away, c.copy))).toBe(true)
    expect(kept(away)).toBe(true)
  })

  it('<root>/git is a link to another folder: nothing is removed, the work tree included', async () => {
    const root = newRoot()
    const away = outside('away-git')
    const c = await changeWithCopy(root, 'failed', 31, { make: false })
    fs.mkdirSync(c.work, { recursive: true })
    fs.writeFileSync(path.join(c.work, 'keep.txt'), 'keep me\n')
    fs.rmSync(path.join(root, 'git'), { recursive: true })
    linkFolder(away, path.join(root, 'git'))
    fs.mkdirSync(path.join(away, c.copy))
    fs.writeFileSync(path.join(away, c.copy, 'keep.txt'), 'keep me\n')
    expect(await removeOldCopies({ root })).toMatch(/1 copy couldn’t be removed/)
    expect(kept(path.join(away, c.copy))).toBe(true)
    expect(kept(c.work)).toBe(true)
  })

  it('the copy itself replaced by a link to another folder: the folder it leads to stays', async () => {
    const root = newRoot()
    const away = outside('away-copy')
    const c = await changeWithCopy(root, 'ready', 31, { make: false })
    fs.mkdirSync(c.gitDir, { recursive: true })
    linkFolder(away, c.work)
    await removeOldCopies({ root })
    expect(kept(away)).toBe(true)
    // An orphan that is a link is never even listed.
    const orphan = path.join(root, 'work', 'orphan-link')
    linkFolder(outside('away-orphan'), orphan)
    expect((await oldCopies(root)).map(x => x.id)).not.toContain('orphan-link')
  })

  it('a change whose copy_path names a folder outside the root is never touched', async () => {
    const root = newRoot()
    const away = outside('away-row')
    const c = await changeWithCopy(root, 'ready', 31, { make: false })
    const there = path.join(away, c.copy)
    fs.mkdirSync(there)
    fs.writeFileSync(path.join(there, 'keep.txt'), 'keep me\n')
    await sql`update code_changes set copy_path = ${there} where id = ${c.id}`
    expect(await oldCopies(root)).toEqual([])
    await removeOldCopies({ root })
    expect(kept(there)).toBe(true)
  })

  it('removeCopy refuses a path that climbs out, the folders themselves, and a git folder that is a link', async () => {
    const root = newRoot()
    const away = outside('away-direct')
    await expect(removeCopy({ work: path.join(root, 'work', '..', '..', path.basename(away)), gitDir: path.join(root, 'git', 'x') }, root)).rejects.toThrow(NOT_A_COPY)
    await expect(removeCopy({ work: path.join(root, 'work'), gitDir: path.join(root, 'git', 'x') }, root)).rejects.toThrow(NOT_A_COPY)
    await expect(removeCopy({ work: path.join(root, 'work', 'x'), gitDir: path.join(root, 'work', 'x') }, root)).rejects.toThrow(NOT_A_COPY)
    fs.mkdirSync(path.join(root, 'work', 'y'))
    linkFolder(away, path.join(root, 'git', 'y'))
    await expect(removeCopy({ work: path.join(root, 'work', 'y'), gitDir: path.join(root, 'git', 'y') }, root)).rejects.toThrow(NOT_A_COPY)
    expect(fs.existsSync(path.join(root, 'work', 'y'))).toBe(true)
    expect(kept(away)).toBe(true)
  })
})

describe('the free space where the copies live (D116)', () => {
  it.skipIf(!!winReason)('is read from the disk (the nearest folder that exists when the root doesn’t yet)', async () => {
    const free = await freeBytes(path.join(tmp, 'not', 'made', 'yet'))
    expect(typeof free).toBe('number')
    expect(free!).toBeGreaterThan(0)
  })

  it('1.9 GB refuses with the line; 2.1 GB doesn’t', async () => {
    expect(MIN_FREE_BYTES).toBe(2 * 1024 ** 3)
    expect(LOW_DISK).toBe('Under 2 GB free on the disk that holds the AI Engineer’s copies.')
    setDiskFreeForTests(1.9 * 1024 ** 3)
    expect(await lowDisk(tmp)).toBe(LOW_DISK)
    setDiskFreeForTests(2.1 * 1024 ** 3)
    expect(await lowDisk(tmp)).toBeNull()
  })
})
