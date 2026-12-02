// Support's two alarms (Slice 6b-2, D78), shown with the failed-night banner and, when the morning
// email is on, as one line in it. Code's own words only: no alarm ever carries a customer's words,
// name, address or subject, nor the mail server's words.
import { db } from '@/lib/db'
import { localZone, nowMs } from '@/lib/utils/clock'
import { hasOutsideKey } from '../outside-keys'
import { INBOX_ERRORS } from './inbox-text'

/** Failed reads in a row before the trouble alarm (a refused sign-in counts at once). */
export const TROUBLE_FAILS = 3
export const WAITED_MS = 24 * 3600_000

export interface SupportAlarm { key: string; text: string; link: string; href: string }

const time = (iso: string, now: number) => {
  const d = new Date(iso)
  const tz = localZone()
  const sameDay = d.toLocaleDateString('en-GB', { timeZone: tz }) === new Date(now).toLocaleDateString('en-GB', { timeZone: tz })
  const hm = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: tz })
  return sameDay ? hm : `${d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: tz })} ${hm}`
}

/** "Support inbox: MarkOS couldn't read it since 09:12", after 3 failed reads or a refused sign-in. */
export async function inboxTrouble(): Promise<SupportAlarm | null> {
  const { data } = await db().from('support_inbox_state').select('product_id, failures, failing_since, last_error').gt('failures', 0).order('failing_since')
  const now = nowMs()
  const bad = (data ?? []).find(r => hasOutsideKey(r.product_id as string, 'imap') && r.failing_since && ((r.failures as number) >= TROUBLE_FAILS || r.last_error === INBOX_ERRORS.refused))
  if (!bad) return null
  return { key: `inbox:${bad.failing_since}`, text: `Support inbox: MarkOS couldn’t read it since ${time(bad.failing_since as string, now)}`, link: 'Open Settings', href: '/settings#connections' }
}

/** "A customer has waited more than a day": a message over 24 hours old that you haven't handled. */
export async function customerWaiting(): Promise<SupportAlarm | null> {
  const before = new Date(nowMs() - WAITED_MS).toISOString()
  // The same states the room always shows the oldest of (lib/ui/support-view.ts OPEN_STATES).
  const { data } = await db().from('support_messages').select('received_at').in('state', ['new', 'waiting', 'triaged']).lt('received_at', before).order('received_at').limit(1)
  const oldest = data?.[0]?.received_at as string | undefined
  if (!oldest) return null
  return { key: `waiting:${oldest}`, text: 'A customer has waited more than a day', link: 'Open Support', href: '/team/support' }
}

export async function supportAlarms(): Promise<SupportAlarm[]> {
  const [trouble, waiting] = await Promise.all([inboxTrouble().catch(() => null), customerWaiting().catch(() => null)])
  return [trouble, waiting].filter((a): a is SupportAlarm => !!a)
}

/** The morning email's lines: the same code-written text. */
export const alarmLines = (alarms: SupportAlarm[]) => alarms.map(a => `${a.text} · ${a.link} in MarkOS`)
