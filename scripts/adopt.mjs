// Opening MarkOS on a server the hourly post check started (review 4b round 2, must-fix 2b).
// That server runs with MARKOS_NO_WAKE=1: it posts, and starts no work by itself. When you open
// MarkOS (or `markos.mjs start` or the night shift attach to it) it becomes a normal server, with
// no restart, so nothing mid-send is cut off: POST /api/opened (local token) clears the flag,
// starts the daytime work left queued and picks up an interrupted night the check's server left
// alone. From then on Resume and the night pick-up work as in any server, the post check sees
// noWake: false in /api/health and stops looking after it, and whoever opened it owns it: the
// window stops it when it closes and nothing is running, as it would a server it started.

/**
 * @param {{ health: () => Promise<{ noWake?: boolean } | null>, post: () => Promise<{ adopted?: boolean } | null> }} o
 * @returns {Promise<boolean>} whether this call turned a post-check server into a normal one
 */
export async function adoptServer(o) {
  const h = await o.health()
  if (!h || h.noWake !== true) return false
  const r = await o.post().catch(() => null)
  return r?.adopted === true
}
