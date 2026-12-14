// Runs once when the MarkOS server starts.
export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return
  // `next build` loads this file too: nothing here may run then (no database, no timers).
  if (process.env.NEXT_PHASE === 'phase-production-build') return
  // While Paused, no AI call starts: every guarded call (lib/company/call.ts) asks the controls.
  const { setPauseCheck } = await import('@/lib/company/call')
  const { isPaused } = await import('@/lib/company/controls')
  setPauseCheck(isPaused)
  const { recoverInterruptedRuns, recoverInterruptedWork } = await import('@/lib/utils/recover-runs')
  await recoverInterruptedRuns()
  // Slice 4b-1: the lease sweep puts back what was cut off when MarkOS stopped (nothing is failed
  // for it), then an interrupted night is picked up (before 07:00) or briefed by code (after).
  // Pause is read first, so nothing restarts while Paused.
  await isPaused().catch(() => true)
  // Read before the publisher's first tick removes it (lib/company/boot.ts applyRestoreHold).
  const { restoredMarkerPath } = await import('@/lib/company/boot')
  const { existsSync } = await import('node:fs')
  const restored = existsSync(restoredMarkerPath())
  const swept = await recoverInterruptedWork()
  // The AI Engineer's preflight (7b-1): one marked running when MarkOS stopped has failed.
  const { failInterruptedPreflight } = await import('@/lib/company/seats')
  await failInterruptedPreflight().catch(err => console.error('[markos] could not close the AI Engineer’s practice run:', (err as Error).message))
  const { pickUpInterruptedNight } = await import('@/lib/engine/execs/night')
  const { noteSkippedNights, startLeaseSweep, wakeAtBoot } = await import('@/lib/company/leases')
  const pickUp = async (r: { interrupted: Array<{ id: string; trigger: string | null; started_at: string | null }> }) => {
    // The post check's server picks up nothing by itself: kept for when you open MarkOS on it.
    noteSkippedNights(r.interrupted)
    await pickUpInterruptedNight(r.interrupted).catch(err => console.error('[markos] could not pick up the interrupted night:', (err as Error).message))
  }
  if (swept?.interrupted.length) await pickUp(swept)
  // Daytime work left queued starts again (review 4b round 2, must-fix 2a): not after a restore,
  // while Paused, or in the post check's server.
  await wakeAtBoot(restored).catch(err => console.error('[markos] could not restart queued work:', (err as Error).message))
  // Drafts from before the Checker (Slice 5a-2): up to 10 a day queued behind everything else.
  // Not after a restore, under the post check's server, a night boot, or while Paused.
  if (!restored && process.env.MARKOS_NO_WAKE !== '1' && process.env.MARKOS_NIGHT_BOOT !== '1') {
    const { isPaused } = await import('@/lib/company/controls')
    if (!(await isPaused().catch(() => true))) {
      const { queueUnchecked } = await import('@/lib/company/checker')
      await queueUnchecked().catch(err => console.error('[markos] could not queue drafts for the Checker:', (err as Error).message))
    }
  }
  // Then every minute: a frozen run's lease runs out and its work goes back.
  startLeaseSweep(pickUp)
  // The Support inbox (Slice 6b-2): read every 15 minutes while MarkOS runs, never while Paused or
  // while Support is off. Not in the post check's server.
  // Senders you erased are erased again first: a restore can bring their rows back (review 6b).
  const { eraseAgain } = await import('@/lib/company/support/actions')
  await eraseAgain().catch(err => console.error('[markos] could not erase again what a restore brought back:', (err as Error).message))
  // The calendar file (Slice 7c-1): its dates as the database has them now, so right after a restore. Never throws.
  const { refreshCalendarFile } = await import('@/lib/company/calendar-file')
  await refreshCalendarFile()
  if (process.env.MARKOS_NO_WAKE !== '1') {
    const { startInboxPoll } = await import('@/lib/company/support/poll')
    startInboxPoll({ restored })
  }
  // Approved posts go out at their scheduled time while MarkOS is running. startPublisher
  // first applies expiry, Away and restore holds (lib/company/boot.ts), so nothing stale
  // can post on the first tick after a long time off.
  const { startPublisher } = await import('@/lib/social/publish')
  await startPublisher()
}
