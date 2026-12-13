import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

// Review 7b sign-in: a FAKE Claude Code sign-in for the tests, never a real one. It is planted where
// MarkOS reads it outside the sandbox: the stand-in `security` (MARKOS_SECURITY_BIN, a Mac) and
// $HOME/.claude/.credentials.json (Linux; HOME is the guard's own folder in every test file).
// tests/setup-env.ts plants one that lasts 8 hours for every file; a test plants its own to try
// another lifetime or shape.

const STUB = path.resolve(__dirname, '../stubs/fake-security.mjs')

/** A fake token: never a real one, and easy to find anywhere it shouldn't be. */
export const fakeToken = (): string => `MARKOS-FAKE-TOKEN-${crypto.randomBytes(12).toString('hex')}`

/** The stored record, as Claude Code keeps it (the fields MarkOS reads, plus one it must never take). */
export function signInRecord(token: string, expiresAt: number, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({ claudeAiOauth: { accessToken: token, refreshToken: `MARKOS-FAKE-REFRESH-${token.slice(-8)}`, expiresAt, scopes: ['user:inference'], subscriptionType: 'max', ...extra } })
}

/** Where the stand-in `security` keeps its record. */
export const securityStore = (): string => path.join(path.dirname(process.env.MARKOS_SECURITY_BIN!), 'store.json')
/** Linux's sign-in file under this test file's HOME. */
export const linuxStore = (home: string = process.env.HOME!): string => path.join(home, '.claude', '.credentials.json')

/** Sets up the stand-in `security` in `dir` and sends MarkOS to it (tests only). */
export function setFakeSecurity(dir: string): void {
  fs.mkdirSync(dir, { recursive: true })
  fs.copyFileSync(STUB, path.join(dir, 'fake-security.mjs'))
  process.env.MARKOS_SECURITY_BIN = path.join(dir, 'fake-security.mjs')
}

/** Plants a fake sign-in in every store MarkOS reads outside the sandbox (raw: the record's exact text). */
export function plantSignIn(o: { token?: string; expiresAt?: number; raw?: string; extraFiles?: string[] } = {}): { token: string; expiresAt: number; files: string[] } {
  const token = o.token ?? fakeToken()
  const expiresAt = o.expiresAt ?? Date.now() + 8 * 3600_000
  const text = o.raw ?? signInRecord(token, expiresAt)
  const files = [linuxStore(), ...(process.env.MARKOS_SECURITY_BIN ? [securityStore()] : []), ...(o.extraFiles ?? [])]
  for (const f of files) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text) }
  return { token, expiresAt, files }
}
