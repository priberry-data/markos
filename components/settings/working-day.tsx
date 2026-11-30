'use client'

import { useId, useState } from 'react'
import { cls, send } from './styles'
import { BusyDot, useSave } from './save'

// Your hours and when Myra may book meetings (until Slice 3 merges her into the Chief of Staff).
// The night cap lives under Spend and caps, so it is not sent from here.
export function WorkingDay(p: { workStart: string; workEnd: string; meetingWindows: string; maxMeetings: number }) {
  const [v, setV] = useState({ ...p, maxMeetings: String(p.maxMeetings) })
  const { busy, run } = useSave()
  const id = useId()
  const field = (k: keyof typeof v, label: string, hint?: string) => (
    <div>
      <label htmlFor={`${id}-${k}`} className={cls.label}>{label}</label>
      <input id={`${id}-${k}`} className={cls.input} value={v[k]} onChange={e => setV({ ...v, [k]: e.target.value })}
        aria-describedby={hint ? `${id}-${k}-hint` : undefined} />
      {hint && <span id={`${id}-${k}-hint`} className={cls.hint}>{hint}</span>}
    </div>
  )
  return (
    <form className="space-y-4" onSubmit={e => {
      e.preventDefault()
      run('day', () => send('/api/profile', 'PATCH', {
        work_start: v.workStart, work_end: v.workEnd, meeting_windows: v.meetingWindows, max_meetings_per_day: Number(v.maxMeetings),
      }), 'Saved. Myra will plan around it.')
    }}>
      <div className="grid gap-4 sm:grid-cols-2">
        {field('workStart', 'Your day starts', 'Like 10:00')}
        {field('workEnd', 'Your day ends', 'Like 19:00')}
        {field('meetingWindows', 'Times meetings may be booked', 'Like 11:00-13:00, 16:00-18:00. The rest is focus time.')}
        {field('maxMeetings', 'Most meetings in a day')}
      </div>
      <button type="submit" className={cls.primary} disabled={busy !== null}><BusyDot on={busy === 'day'} />Save working day</button>
    </form>
  )
}
