import { TeamScreen } from '@/components/team/roster'
import { teamView } from '@/lib/ui/team'

export const dynamic = 'force-dynamic'

// Team: the seats working this week, the Chief of Staff always, then "(n) more join when
// there's work". How the team works and every playbook live under Team > More.
export default async function TeamPage() {
  return <TeamScreen view={await teamView()} />
}
