'use client'

import { cls, send } from './styles'
import { BusyDot, useSave } from './save'
import type { RepeatView } from '@/lib/ui/settings-view'

// Settings > Repeats (Slice 4a-5): each repeat, when it runs, its last and next run, with Pause,
// Resume and Delete. A repeat restored from a backup waits until you resume it.
const day = (iso: string | null, tz: string) => iso ? new Date(iso).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: tz }) : null

export function Repeats({ repeats, tz }: { repeats: RepeatView[]; tz: string }) {
  const { busy, run } = useSave()
  const act = (id: string, action: 'pause' | 'resume' | 'delete', ok: string) =>
    run(`${action}:${id}`, () => send('/api/routines', 'POST', { action, id }), ok)
  return (
    <ul className={cls.list}>
      {repeats.map(r => (
        <li key={r.id} className={cls.row}>
          <div className="min-w-0 flex-1 space-y-0.5">
            <p className="text-mk-text [overflow-wrap:anywhere]">{r.name}</p>
            <p className={cls.note}>
              {r.words}
              {r.last ? ` · last ran ${day(r.last, tz)}` : ' · hasn’t run yet'}
              {r.held ? ' · Restored from a backup' : r.paused ? ' · Paused' : r.next ? ` · next ${day(r.next, tz)}` : ''}
            </p>
          </div>
          {r.held || r.paused
            ? <button type="button" className={cls.secondary} disabled={busy !== null} onClick={() => act(r.id, 'resume', 'Resumed')}><BusyDot on={busy === `resume:${r.id}`} />Resume</button>
            : <button type="button" className={cls.secondary} disabled={busy !== null} onClick={() => act(r.id, 'pause', 'Paused')}><BusyDot on={busy === `pause:${r.id}`} />Pause</button>}
          <button type="button" className={cls.secondary} disabled={busy !== null} onClick={() => act(r.id, 'delete', 'Deleted')}><BusyDot on={busy === `delete:${r.id}`} />Delete</button>
        </li>
      ))}
    </ul>
  )
}
