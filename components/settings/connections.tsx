import { CopyButton } from '@/components/engine/copy-button'
import type { SettingsView } from '@/lib/ui/settings-view'
import { State } from './state'
import { cls } from './styles'

// Accounts MarkOS can post to, product databases the Analytics seat reads, and the email
// setup. Nothing posts or sends without your click.

const SQL = `-- Run once in each product's Supabase project → SQL editor.
-- Creates a login that can only READ. Pick your own strong password.
create role markos_reader with login password 'CHOOSE-A-STRONG-PASSWORD' bypassrls;
grant connect on database postgres to markos_reader;
grant usage on schema public to markos_reader;
grant select on all tables in schema public to markos_reader;
alter default privileges in schema public grant select on tables to markos_reader;
alter role markos_reader set default_transaction_read_only = on;`

export function Connections({ c }: { c: SettingsView['connections'] }) {
  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h3 className="font-medium text-mk-text">Social accounts</h3>
        <p className={cls.note}>Approved posts go out at their time. Nothing posts without your Approve. Needs the platform’s app keys in .env.local.</p>
        <ul className={cls.list}>
          {c.social.map(s => (
            <li key={s.id} className={cls.row}>
              <span className="text-mk-text">{s.name}{s.connected && s.username ? <span className="text-sm text-mk-muted"> · {s.username}</span> : null}</span>
              {s.connected
                ? <State on>Connected</State>
                : <a href={s.connectHref} className={cls.secondary}>Connect {s.name}</a>}
            </li>
          ))}
        </ul>
      </div>

      <div className="space-y-1">
        <h3 className="font-medium text-mk-text">Email</h3>
        <p className={cls.note}>Emails to other people go out through Resend, only when you press Send. Set RESEND_API_KEY and RESEND_FROM_EMAIL (an address on a domain you verified in Resend) in .env.local, then restart MarkOS.</p>
        <div className={cls.row}>
          <span className="text-mk-text">Resend</span>
          <State on={c.email.ready}>
            {c.email.ready ? 'Ready to send' : c.email.missing === 'from' ? 'Needs RESEND_FROM_EMAIL' : 'Not set up, so sending is off'}
          </State>
        </div>
      </div>

      <div className="space-y-1">
        <h3 className="font-medium text-mk-text">Product databases</h3>
        <p className={cls.note}>Analytics reads your products’ own databases, read-only, for real numbers. Until one is connected, revenue, users and sign-ups stay “unknown”.</p>
        <ul className={cls.list}>
          {c.data.map(d => (
            <li key={d.envVar} className={cls.row}>
              <span className="min-w-0 text-mk-text">{d.name} <code className={cls.code}>{d.envVar}</code></span>
              <State on={d.connected}>{d.connected ? 'Connected' : 'Not connected'}</State>
            </li>
          ))}
        </ul>
        <details className="pt-2">
          <summary className={`${cls.link} cursor-pointer`}>How to connect a product (5 minutes)</summary>
          <ol className="mt-3 list-decimal space-y-2 pl-5 text-mk-body">
            <li>
              In that product’s Supabase project, open the SQL editor and run this, with your own password:
              <div className="relative mt-2">
                <pre className="overflow-x-auto rounded-lg border border-mk-line bg-mk-bg p-3 pr-20 text-sm text-mk-text">{SQL}</pre>
                <div className="absolute right-2 top-2"><CopyButton text={SQL} /></div>
              </div>
            </li>
            <li>In Supabase, open Connect and copy the session pooler connection string. Put <code className={cls.code}>markos_reader</code> and your password into it.</li>
            <li>Add it to <code className={cls.code}>.env.local</code> in MarkOS as the name shown above, then reopen MarkOS.</li>
          </ol>
          <p className={`${cls.note} mt-3`}>Three locks keep it read-only: the login itself, a check on every query before it runs, and a read-only transaction. The password stays on this computer, never in git or the backups.</p>
        </details>
      </div>
    </div>
  )
}
