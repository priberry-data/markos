'use client'

import { cls, send } from './styles'
import { BusyDot, useSave } from './save'
import { State } from './state'
import type { KeepLocalView } from '@/lib/ui/settings-view'
import { KEEP_LOCAL_BACKUPS, KEEP_LOCAL_LINE } from '@/lib/ui/settings'

// Keep everything on this computer (Slice 4a-1). Saved on this computer, not in your data, so a
// restore can't turn it off; on a new computer, turn it on again.
export function KeepLocal({ k }: { k: KeepLocalView }) {
  const { busy, run } = useSave()
  return (
    <div className="space-y-2">
      <div className={cls.row}>
        <span className="min-w-0 flex-1 text-mk-text">Keep everything on this computer</span>
        <State on={k.on}>{k.on ? 'On' : 'Off'}</State>
        {!k.forced && (
          <button type="button" className={cls.secondary} disabled={busy !== null}
            onClick={() => run('keep-local', () => send('/api/settings/privacy', 'POST', { keepLocal: !k.on }), k.on ? 'Turned off' : 'Turned on')}>
            <BusyDot on={busy === 'keep-local'} />{k.on ? 'Turn off' : 'Turn on'}
          </button>
        )}
      </div>
      <p className={cls.note}>{KEEP_LOCAL_LINE}{k.mac ? ` ${KEEP_LOCAL_BACKUPS}` : ''}</p>
      {k.forced && <p className={cls.note}>MARKOS_KEEP_LOCAL=1 is set, so it stays on.</p>}
      {k.unreadable && <p className={cls.note} role="alert">{k.unreadable}</p>}
      {!k.on && k.notHere.length > 0 && (
        <p className={cls.note}>To turn it on, first move these to a model on this computer: {k.notHere.join(', ')}.</p>
      )}
      {k.on && k.notHere.length > 0 && (
        <p className={cls.note}>While it’s on, work for these is refused, because their AI isn’t on this computer: {k.notHere.join(', ')}. Move them to a model on this computer, or turn this off.</p>
      )}
      {!k.chosen && !k.forced && !k.unreadable && <p className={cls.note}>You haven’t chosen, so it follows your models: it turns on by itself the first time every seat runs on this computer, and then stays on until you turn it off.</p>}
      <p className={cls.note}>It is saved on this computer, not with your data: a restore never turns it off, and on a new computer you turn it on again.</p>
    </div>
  )
}
