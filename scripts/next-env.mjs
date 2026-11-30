// The environment every `next build` and `next start` that MarkOS runs on your computer gets.
// Next.js sends anonymous usage telemetry unless NEXT_TELEMETRY_DISABLED is set, so MarkOS
// always sets it. Pure, so tests/utils/next-env.test.ts can check it. (The Mac's Desktop app
// and night shift start Next from scripts/lib-start.sh, which exports the same variable.)

/** @param {Record<string, string | undefined>} [env] @returns {Record<string, string | undefined>} */
export function nextEnv(env = process.env) {
  return { ...env, NEXT_TELEMETRY_DISABLED: '1' }
}
