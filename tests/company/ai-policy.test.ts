import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { POLICY_UNREADABLE, aiPolicy, aiPolicyFile, keepEverythingLocal, noteModelsLoaded, setKeepLocal, updateAiPolicy, writeAiPolicy } from '@/lib/company/privacy'
import { backupDirFor, readAiPolicy } from '../../scripts/paths.mjs'
import { checkLocalRequest } from '@/lib/utils/local-guard'
import { loadModelOverrides } from '@/lib/company/seats'
import { setModelOverrides } from '@/lib/llm/models'
import { readSource } from '../source'

// Keep everything on this computer lives in ai-policy.json beside ai.json, never in the database
// (Slice 4a-1, D20), so a restore can't loosen it.
const forced = process.env.MARKOS_FORCE_MODEL
afterEach(() => {
  fs.rmSync(aiPolicyFile(), { force: true })
  delete process.env.MARKOS_KEEP_LOCAL
  process.env.MARKOS_FORCE_MODEL = forced
})

describe('ai-policy.json', () => {
  it('is written whole through a rename, readable only by you on Mac and Linux', () => {
    writeAiPolicy({ keepLocal: true })
    expect(aiPolicy().keepLocal).toBe(true)
    expect(fs.readdirSync(path.dirname(aiPolicyFile())).some(f => f.endsWith('.tmp'))).toBe(false)
    if (process.platform !== 'win32') expect(fs.statSync(aiPolicyFile()).mode & 0o777).toBe(0o600)
    writeAiPolicy({ keepLocal: false })
    expect(aiPolicy().keepLocal).toBe(false)
  })

  it('a second write in the same clock tick is read, not served from the cache (Windows CI, 5a)', () => {
    fs.mkdirSync(path.dirname(aiPolicyFile()), { recursive: true })
    const t = new Date('2026-12-01T12:00:00Z')
    fs.writeFileSync(aiPolicyFile(), '{"keepLocal": false}')
    fs.utimesSync(aiPolicyFile(), t, t)
    expect(keepEverythingLocal()).toBe(false)
    fs.writeFileSync(aiPolicyFile(), '{"keepLocal": false, "fallback": ')
    fs.utimesSync(aiPolicyFile(), t, t)
    expect(keepEverythingLocal()).toBe(true)
  })

  it('MARKOS_KEEP_LOCAL=1 beats a file that says off', () => {
    writeAiPolicy({ keepLocal: false })
    expect(keepEverythingLocal()).toBe(false)
    process.env.MARKOS_KEEP_LOCAL = '1'
    expect(keepEverythingLocal()).toBe(true)
  })

  it('unset, it follows the models: on when every seat is on this computer', async () => {
    process.env.MARKOS_FORCE_MODEL = 'fake:fake'
    await loadModelOverrides()
    expect(keepEverythingLocal()).toBe(false)
    expect(aiPolicy().derivedKeepLocal).toBe(false)
    process.env.MARKOS_FORCE_MODEL = 'fake:local'
    await loadModelOverrides()
    expect(keepEverythingLocal()).toBe(true)
    // The start script reads what the server last worked out (F7).
    expect(aiPolicy().derivedKeepLocal).toBe(true)
  })

  it('turning it on with a seat on a cloud AI is refused, and names the seats', async () => {
    process.env.MARKOS_FORCE_MODEL = 'fake:fake'
    const r = await setKeepLocal(true)
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.seats.map(s => s.key)).toContain('cmo')
      expect(r.error).toMatch(/First move these to a model on this computer: .*CMO/)
    }
    expect(aiPolicy().keepLocal).toBeUndefined()
    // Off always works.
    expect(await setKeepLocal(false)).toEqual({ ok: true, keepLocal: false })
    process.env.MARKOS_FORCE_MODEL = 'fake:local'
    expect(await setKeepLocal(true)).toEqual({ ok: true, keepLocal: true })
    expect(aiPolicy().keepLocal).toBe(true)
  })

  it('the route refuses a change without the MarkOS window’s nonce', () => {
    const base = { method: 'POST', host: '127.0.0.1:3001', origin: 'http://127.0.0.1:3001', secFetchSite: 'same-origin', token: null, path: '/api/settings/privacy' }
    expect(checkLocalRequest({ ...base, nonce: null }, 'tok', 'n1').ok).toBe(false)
    expect(checkLocalRequest({ ...base, nonce: 'n1' }, 'tok', 'n1').ok).toBe(true)
    // The night shift's token doesn't open it.
    expect(checkLocalRequest({ ...base, origin: null, secFetchSite: null, token: 'tok', nonce: null }, 'tok', 'n1').ok).toBe(false)
  })

  it('neither restore script reads or writes ai-policy.json', () => {
    for (const f of ['scripts/restore-data.sh', 'scripts/native-db.mjs', 'scripts/restore-hold.sql']) {
      expect(readSource(path.join(__dirname, '..', '..', f))).not.toContain('ai-policy')
    }
  })
})

describe('review 4a: the switch can’t be lost, and a broken file fails closed', () => {
  it('the first time it works out as on, it is saved as on: moving a seat to a cloud AI later doesn’t turn it off', async () => {
    process.env.MARKOS_FORCE_MODEL = 'fake:local'
    await loadModelOverrides()
    expect(aiPolicy().keepLocal).toBe(true)
    process.env.MARKOS_FORCE_MODEL = 'fake:fake'
    await loadModelOverrides()
    expect(keepEverythingLocal()).toBe(true)
    expect(aiPolicy().keepLocal).toBe(true)
  })

  it('a restore before the server starts: the server last saw it on, so it is saved on, not lost', async () => {
    writeAiPolicy({ derivedKeepLocal: true })
    process.env.MARKOS_FORCE_MODEL = 'fake:fake'
    await loadModelOverrides()
    expect(aiPolicy().keepLocal).toBe(true)
    expect(keepEverythingLocal()).toBe(true)
  })

  it('a fresh install with a cloud AI (round 2): the built-in Claude plan seats or a Gemini key leave it off and save nothing', () => {
    // No forced test model: the models a new install really has.
    delete process.env.MARKOS_FORCE_MODEL
    expect(fs.existsSync(aiPolicyFile())).toBe(false)
    try {
      setModelOverrides({})
      noteModelsLoaded()
      expect(aiPolicy().keepLocal).toBeUndefined()
      expect(keepEverythingLocal()).toBe(false)
      setModelOverrides({ _default: 'gemini:gemini-flash' })
      noteModelsLoaded()
      expect(aiPolicy().keepLocal).toBeUndefined()
      expect(keepEverythingLocal()).toBe(false)
    } finally {
      setModelOverrides({})
    }
  })

  it('never worked out as on: nothing is saved, and it stays off', async () => {
    process.env.MARKOS_FORCE_MODEL = 'fake:fake'
    await loadModelOverrides()
    expect(aiPolicy().keepLocal).toBeUndefined()
    expect(keepEverythingLocal()).toBe(false)
  })

  it('a file that is there but can’t be read: on, never rewritten, and changes are refused', async () => {
    fs.mkdirSync(path.dirname(aiPolicyFile()), { recursive: true })
    fs.writeFileSync(aiPolicyFile(), '{"keepLocal": false, "fallback": ')
    expect(keepEverythingLocal()).toBe(true)
    expect(() => updateAiPolicy({ simpleAnswers: [] })).toThrow(POLICY_UNREADABLE)
    noteModelsLoaded()
    expect(readSource(aiPolicyFile())).toBe('{"keepLocal": false, "fallback": ')
    expect(await setKeepLocal(false)).toMatchObject({ ok: false, error: POLICY_UNREADABLE })
    // The backup script reads it the same way: on, so no iCloud Drive.
    const policy = await readAiPolicy(path.dirname(aiPolicyFile()))
    expect(policy).toEqual({ keepLocal: true })
    expect(backupDirFor({ env: {}, support: '/s', policy, platform: 'darwin', home: '/h', icloudExists: true }).where).toBe('here')
    // Settings says so (round 2).
    const { keepLocalView } = await import('@/lib/ui/settings-view')
    expect(keepLocalView({}).unreadable).toBe(POLICY_UNREADABLE)
  })

  it('a file the backup script isn’t allowed to read reads as on too (round 2); only a missing one is empty', async () => {
    if (process.platform === 'win32' || process.getuid?.() === 0) return
    const dir = fs.mkdtempSync(path.join(path.dirname(aiPolicyFile()), 'locked-'))
    fs.writeFileSync(path.join(dir, 'ai-policy.json'), '{"keepLocal": false}')
    fs.chmodSync(path.join(dir, 'ai-policy.json'), 0o000)
    try {
      expect(await readAiPolicy(dir)).toEqual({ keepLocal: true })
    } finally {
      fs.chmodSync(path.join(dir, 'ai-policy.json'), 0o600)
      fs.rmSync(dir, { recursive: true, force: true })
    }
    expect(await readAiPolicy(path.join(path.dirname(aiPolicyFile()), 'no-such-folder'))).toEqual({})
  })
})
