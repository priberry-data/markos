// Slice 7b-4 (D100): the one line that says how the AI Engineer runs on Windows, shown wherever it
// is offered on a Windows computer (its hire card, Settings → AI Engineer). One constant, so every
// place says exactly the same words (tests/ui/public-copy.test.ts checks them).

// Coordinator ruling on F12 (3 Dec 2026): until someone runs the WSL2 check by hand on a real
// Windows PC, the line says only what is true. When F12 is recorded done, it becomes "checked by hand".
export const WINDOWS_ENGINEER_LABEL = 'Windows: through WSL2. Its process handling is checked automatically; it hasn’t been tried on a real Windows PC yet.'

/** The line on Windows, null elsewhere. */
export function windowsEngineerLabel(platform: string = process.platform): string | null {
  return platform === 'win32' ? WINDOWS_ENGINEER_LABEL : null
}
