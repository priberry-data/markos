'use client'

import { cls, send } from './styles'
import { BusyDot, useSave } from './save'
import { State } from './state'
import type { EngineerSettingsView } from '@/lib/ui/settings-view'

// Settings → AI Engineer (Slice 7b-3): whether its pull requests say an AI prepared them (D98,
// off unless you tick it), and its copies of your repos on this computer with their size (D116).
export function AiEngineerSettings({ e }: { e: EngineerSettingsView }) {
  const { busy, run } = useSave()
  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <div className={cls.row}>
          <span className="min-w-0 flex-1 text-mk-text">Say in each pull request that an AI prepared it</span>
          <State on={e.saysAi}>{e.saysAi ? 'On' : 'Off'}</State>
          <button type="button" className={cls.secondary} disabled={busy !== null}
            onClick={() => run('says-ai', () => send('/api/settings/engineer', 'POST', { saysAi: !e.saysAi }), e.saysAi ? 'Turned off' : 'Turned on')}>
            <BusyDot on={busy === 'says-ai'} />{e.saysAi ? 'Turn off' : 'Turn on'}
          </button>
        </div>
        <p className={cls.note}>Off: a pull request has your words as its title, and lists the files, the test counts and the review’s verdict, with nothing naming MarkOS or an AI. GitHub shows whoever made the write access as its author.</p>
      </div>
      <div className="space-y-1">
        <h3 className="font-medium text-mk-text">Its copies of your repos on this computer</h3>
        {e.copies.length === 0
          ? <p className={cls.note}>None right now.</p>
          : (
            <ul className={cls.list}>
              {e.copies.map(c => (
                <li key={c.folder} className={cls.row}>
                  <span className="min-w-0 flex-1 break-all text-sm text-mk-body">{c.words ? `“${c.words}”` : 'No change names this copy'}<span className="block text-mk-muted">{c.folder}</span></span>
                  <span className="text-sm text-mk-muted">{c.size}</span>
                </li>
              ))}
            </ul>
          )}
        <p className={cls.note}>A copy goes when you say No on its change, or when its pull request is merged or closed on GitHub. A copy with no open pull request goes after 30 days. The AI Engineer doesn’t start a run while the disk that holds its copies has under 2 GB free.</p>
      </div>
      {e.wsl && (
        <div className="space-y-1">
          <h3 className="font-medium text-mk-text">The WSL2 distro it runs in</h3>
          <p className={cls.note} data-windows-label>{e.wsl.label}</p>
          {e.wsl.problem
            ? <p className={cls.note}>{e.wsl.problem}</p>
            : (
              <ul className={cls.list}>
                {e.wsl.distros.map(d => (
                  <li key={d.name} className={cls.row}>
                    <span className="min-w-0 flex-1 break-all text-sm text-mk-body">{d.label}</span>
                    {e.wsl!.picked === d.name
                      ? <State on>In use</State>
                      : d.usable && (
                        <button type="button" className={cls.secondary} disabled={busy !== null}
                          onClick={() => run(`wsl-${d.name}`, () => send('/api/settings/engineer', 'POST', { distro: d.name }), `Uses ${d.name}`)}>
                          <BusyDot on={busy === `wsl-${d.name}`} />Use
                        </button>
                      )}
                  </li>
                ))}
              </ul>
            )}
          {e.wsl.rootUser && <p className={cls.note}>{e.wsl.rootUser}</p>}
          <p className={cls.note}>Claude Code, git, bubblewrap and Node are installed inside it, and Claude Code is signed in there with your Claude plan. Its copies of your repos live inside it.</p>
          <p className={cls.note}>Picking another distro leaves the copies made in this one inside it: MarkOS no longer lists or removes them.</p>
        </div>
      )}
    </div>
  )
}
