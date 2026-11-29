// Which system the shared database runtime (Postgres and PostgREST, see native-db.mjs) was set up
// for. It matters when the same computer starts running MarkOS under a different Node: an Apple
// silicon Mac whose Intel Node (Homebrew's x64 build, under Rosetta) used to get the x64 runtime
// now gets the arm64 one. The old PostgREST would then be kept while Postgres switched, and the
// database wouldn't start. So the runtime records its system, and is set up again when it changes.
import fs from 'node:fs'
import path from 'node:path'

const RECORD = 'target.json'

/**
 * @param {string} runtime the runtime folder
 * @param {string} target  e.g. 'darwin-arm64'
 * @param {Record<string, string>} packages target -> embedded-postgres package name
 * @returns {{ mismatch: boolean, from: string | null }}
 */
export function runtimeTarget(runtime, target, packages) {
  try {
    const recorded = JSON.parse(fs.readFileSync(path.join(runtime, RECORD), 'utf8')).target
    if (typeof recorded === 'string') return { mismatch: recorded !== target, from: recorded }
  } catch { /* no record yet: work it out from what is installed */ }
  const installed = (t) => Boolean(packages[t]) && fs.existsSync(path.join(runtime, 'node_modules', packages[t], 'package.json'))
  // A runtime already holding this system's Postgres is a match, never a reason to start over.
  if (installed(target)) return { mismatch: false, from: target }
  const other = Object.keys(packages).find((t) => t !== target && installed(t))
  return other ? { mismatch: true, from: other } : { mismatch: false, from: null }
}

export function recordTarget(runtime, target) {
  fs.mkdirSync(runtime, { recursive: true })
  fs.writeFileSync(path.join(runtime, RECORD), JSON.stringify({ target }) + '\n')
}

/** Removes what was installed for another system, so install() sets it up again. */
export function resetRuntime(runtime) {
  for (const f of ['node_modules', 'package.json', 'package-lock.json', 'bin', RECORD]) {
    fs.rmSync(path.join(runtime, f), { recursive: true, force: true })
  }
}
