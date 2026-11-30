// "Keep everything on this computer" (FINAL §9). Slice 4 makes it a switch in Settings, stored
// in the database. For now it reads MARKOS_KEEP_LOCAL=1, and the one thing it stops is the
// morning brief by email (lib/company/brief-email.ts): with it on, nothing is sent and a new
// address can't be confirmed. Read at call time, so a test can flip it.

export function keepEverythingLocal(env: Record<string, string | undefined> = process.env): boolean {
  return env.MARKOS_KEEP_LOCAL?.trim() === '1'
}
