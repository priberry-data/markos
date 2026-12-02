import Link from 'next/link'
import { AddRole } from '@/components/team/add-role'
import { addRoleStates } from '@/lib/company/hiring'
import { TEMPLATES } from '@/lib/company/templates'
import { hrefFor } from '@/lib/ui/route-map'

export const dynamic = 'force-dynamic'

const linkCls = 'rounded font-medium text-mk-accent-soft underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-mk-accent'

// "+ Add a role" (6a-3): the five roles you can add, and the AI Engineer as planned. Making a card
// adds nobody: the card waits in Needs you, and a role joins only when you click Approve there.
export default async function AddRolePage() {
  const states = await addRoleStates()
  const roles = TEMPLATES.map(({ key, name, role, looksAt, never, firstWeek, planned }) => ({ t: { key, name, role, looksAt, never, firstWeek, planned }, state: states[key] }))
  return (
    <div className="mx-auto max-w-3xl space-y-6 px-4 py-8 md:px-8">
      <header className="space-y-2">
        <p><Link href={hrefFor('team')} className={linkCls}>Team</Link></p>
        <h1 className="text-2xl font-bold text-mk-text sm:text-3xl">Add a role</h1>
        <p className="text-mk-body">
          Pick a role and Myra puts a card in Needs you with its price. Nothing joins the team until you click Approve there.
          Every new role starts with a trial of 14 full nights (nights you’re Away or Paused don’t count). At the end you choose Keep, Extend or Retire. Custom roles are planned.
        </p>
      </header>
      <AddRole roles={roles} />
    </div>
  )
}
